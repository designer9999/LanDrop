//! Connections: the UUID handshake, then framed reads and writes on one TCP
//! stream.

use std::net::SocketAddr;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time;

use super::frame::{MAX_CONTROL_FRAME_BYTES, Message, TCP_PORT, encode_frame, validate_message};
use crate::error::AppError;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
pub(crate) const CONTROL_IO_TIMEOUT: Duration = Duration::from_secs(30);
pub(crate) const FILE_IDLE_TIMEOUT: Duration = Duration::from_secs(120);

/// Which side of the UUID handshake this device is.
#[derive(Clone, Copy)]
pub(crate) enum HandshakeSide {
    /// Connected out: sends its UUID first, then reads the peer's.
    Initiator,
    /// Accepted the connection: reads the peer's UUID, then answers with its own.
    Acceptor,
}

/// The handshake every session and probe opens with: each side sends its 16
/// UUID bytes. This identifies a peer but does not cryptographically
/// authenticate it. Returns the peer's UUID.
pub(crate) async fn exchange_uuids(
    stream: &mut TcpStream,
    my_uuid: &[u8; 16],
    side: HandshakeSide,
) -> Result<[u8; 16], AppError> {
    let mut peer_uuid = [0u8; 16];
    if let HandshakeSide::Acceptor = side {
        read_peer_uuid(stream, &mut peer_uuid).await?;
    }
    stream
        .write_all(my_uuid)
        .await
        .map_err(|e| AppError::io("Failed to send local identity", e))?;
    stream
        .flush()
        .await
        .map_err(|e| AppError::io("Failed to flush identity handshake", e))?;
    if let HandshakeSide::Initiator = side {
        read_peer_uuid(stream, &mut peer_uuid).await?;
    }
    Ok(peer_uuid)
}

async fn read_peer_uuid(stream: &mut TcpStream, peer_uuid: &mut [u8; 16]) -> Result<(), AppError> {
    stream
        .read_exact(peer_uuid)
        .await
        .map_err(|e| AppError::io("Failed to read peer identity", e))?;
    Ok(())
}

/// One TCP stream after its handshake. Each connection has one user, which
/// reads and writes it in turn.
pub(crate) struct Connection {
    stream: TcpStream,
    /// The peer advertises `ack` (see `mark_ack_capable`).
    ack_capable: bool,
    #[cfg(windows)]
    tailnet_route: Option<(
        std::net::Ipv4Addr,
        Option<crate::discovery::tailnet::windows::RouteBinding>,
    )>,
}

impl Connection {
    pub(crate) fn from_stream(stream: TcpStream) -> Self {
        #[cfg(windows)]
        let tailnet_route = stream
            .peer_addr()
            .ok()
            .and_then(|address| match address.ip() {
                std::net::IpAddr::V4(ip) if crate::discovery::tailnet::is_tailscale_ipv4(ip) => {
                    Some((ip, crate::discovery::tailnet::windows::binding_for(ip)))
                }
                _ => None,
            });
        Self {
            stream,
            ack_capable: false,
            #[cfg(windows)]
            tailnet_route,
        }
    }

    /// The peer is known to advertise `ack`. From then on a unit that carried
    /// an id and gets no acknowledgement is a failed send, not `Sent`.
    pub(crate) fn mark_ack_capable(&mut self) {
        self.ack_capable = true;
    }

    pub(crate) fn is_ack_capable(&self) -> bool {
        self.ack_capable
    }

    /// Windows tailnet sockets must never continue under a stale adapter/profile
    /// snapshot. This is route validation, not cryptographic UUID authentication.
    pub(crate) fn ensure_current_route(&self) -> Result<(), AppError> {
        #[cfg(windows)]
        if let Some((ip, binding)) = self.tailnet_route
            && (binding.is_none() || crate::discovery::tailnet::windows::binding_for(ip) != binding)
        {
            return Err(AppError::connection(
                "Tailscale route changed; reconnect before sending again",
            ));
        }
        Ok(())
    }

    /// Accept incoming connection: read sender's UUID, send our UUID back.
    /// Returns (connection, sender_uuid_string).
    pub(crate) async fn from_incoming(
        mut stream: TcpStream,
        my_uuid: &[u8; 16],
    ) -> Result<(Self, String), AppError> {
        stream.set_nodelay(true)?;

        let peer_uuid = time::timeout(
            HANDSHAKE_TIMEOUT,
            exchange_uuids(&mut stream, my_uuid, HandshakeSide::Acceptor),
        )
        .await
        .map_err(|_| AppError::timeout("Incoming identity handshake timed out"))??;

        let sender_id = uuid::Uuid::from_bytes(peer_uuid).to_string();
        Ok((Self::from_stream(stream), sender_id))
    }

    /// Connect to a peer: send our UUID and verify the UUID they return.
    pub(crate) async fn from_outgoing(
        mut stream: TcpStream,
        my_uuid: &[u8; 16],
        expected_peer_uuid: &[u8; 16],
    ) -> Result<Self, AppError> {
        stream.set_nodelay(true)?;

        let peer_uuid = time::timeout(
            HANDSHAKE_TIMEOUT,
            exchange_uuids(&mut stream, my_uuid, HandshakeSide::Initiator),
        )
        .await
        .map_err(|_| AppError::timeout("Outgoing identity handshake timed out"))??;

        if peer_uuid != *expected_peer_uuid {
            let expected = uuid::Uuid::from_bytes(*expected_peer_uuid);
            let received = uuid::Uuid::from_bytes(peer_uuid);
            return Err(AppError::protocol(format!(
                "Peer identity mismatch: expected {expected}, received {received}"
            )));
        }

        Ok(Self::from_stream(stream))
    }

    pub(crate) async fn send_message(&mut self, msg: &Message) -> Result<(), AppError> {
        self.ensure_current_route()?;
        self.write_message(msg).await?;
        self.flush(
            CONTROL_IO_TIMEOUT,
            "Timed out flushing control message",
            "Failed to flush control message",
        )
        .await?;
        self.ensure_current_route()?;
        Ok(())
    }

    /// Write one frame without flushing; a batch flushes after each file.
    pub(crate) async fn write_message(&mut self, msg: &Message) -> Result<(), AppError> {
        let frame = encode_frame(msg)?;
        time::timeout(CONTROL_IO_TIMEOUT, self.stream.write_all(&frame))
            .await
            .map_err(|_| AppError::timeout("Timed out sending control message"))?
            .map_err(|e| AppError::io("Failed to send control message", e))
    }

    /// Write raw file bytes.
    pub(crate) async fn write_file_chunk(&mut self, bytes: &[u8]) -> Result<(), AppError> {
        time::timeout(FILE_IDLE_TIMEOUT, self.stream.write_all(bytes))
            .await
            .map_err(|_| AppError::timeout("File transfer timed out while sending data"))?
            .map_err(|e| AppError::io("Failed to send file data", e))
    }

    /// Flush what was written within `limit`. The two texts are the error
    /// when the limit passes and when the flush fails.
    pub(crate) async fn flush(
        &mut self,
        limit: Duration,
        timed_out: &str,
        failed: &str,
    ) -> Result<(), AppError> {
        time::timeout(limit, self.stream.flush())
            .await
            .map_err(|_| AppError::timeout(timed_out))?
            .map_err(|e| AppError::io(failed.to_string(), e))
    }

    /// Read one framed message.
    ///
    /// `Ok(None)` means the peer closed cleanly before sending any byte of the
    /// next frame. A partial length, partial payload, timeout, invalid JSON, or
    /// invalid message is an error.
    pub(crate) async fn recv_message(&mut self) -> Result<Option<Message>, AppError> {
        self.ensure_current_route()?;
        let r = &mut self.stream;
        let mut len_buf = [0u8; 4];
        // One budget for the whole frame: three separate timeouts would let a
        // peer stretch a single frame to three times the limit.
        let deadline = time::Instant::now() + CONTROL_IO_TIMEOUT;

        let first_byte_count = time::timeout_at(deadline, r.read(&mut len_buf[..1]))
            .await
            .map_err(|_| AppError::timeout("Timed out waiting for a control message"))?
            .map_err(|e| AppError::io("Failed to read control frame", e))?;
        if first_byte_count == 0 {
            return Ok(None);
        }

        time::timeout_at(deadline, r.read_exact(&mut len_buf[1..]))
            .await
            .map_err(|_| AppError::timeout("Timed out reading control frame length"))?
            .map_err(|e| AppError::io("Truncated control frame length", e))?;

        let len = u32::from_be_bytes(len_buf) as usize;

        if len == 0 {
            return Err(AppError::protocol("Empty control frame"));
        }
        if len > MAX_CONTROL_FRAME_BYTES {
            return Err(AppError::protocol(format!(
                "Control message too large: {len} bytes (maximum {MAX_CONTROL_FRAME_BYTES})"
            )));
        }

        let mut buf = vec![0u8; len];
        time::timeout_at(deadline, r.read_exact(&mut buf))
            .await
            .map_err(|_| AppError::timeout("Timed out reading control frame payload"))?
            .map_err(|e| AppError::io("Truncated control frame payload", e))?;

        let message: Message = serde_json::from_slice(&buf)
            .map_err(|e| AppError::protocol(format!("Invalid control message: {e}")))?;
        validate_message(&message)?;
        self.ensure_current_route()?;
        Ok(Some(message))
    }

    #[cfg(all(test, windows))]
    pub(crate) async fn recv_raw(&mut self, buf: &mut [u8]) -> Result<usize, AppError> {
        let deadline = time::Instant::now() + FILE_IDLE_TIMEOUT;
        match self.recv_raw_until(buf, deadline).await? {
            Some(read) => Ok(read),
            None => Err(AppError::timeout(
                "File transfer timed out waiting for data",
            )),
        }
    }

    /// Read file bytes, waiting no later than `deadline`. `Ok(None)` means
    /// nothing arrived in time; the caller decides whether that is a stall.
    pub(crate) async fn recv_raw_until(
        &mut self,
        buf: &mut [u8],
        deadline: time::Instant,
    ) -> Result<Option<usize>, AppError> {
        if buf.is_empty() {
            return Ok(Some(0));
        }

        self.ensure_current_route()?;
        let Ok(read) = time::timeout_at(deadline, self.stream.read(buf)).await else {
            return Ok(None);
        };
        let read = read.map_err(|e| AppError::io("Failed to receive file data", e))?;
        self.ensure_current_route()?;
        if read == 0 {
            return Err(AppError::protocol(
                "Peer closed the connection before the file was complete",
            ));
        }
        Ok(Some(read))
    }
}

/// Bind Windows tailnet traffic to the verified adapter's own source address.
/// No system route, VPN setting, or Tailscale control API is changed here.
pub(crate) async fn connect_stream(addr: SocketAddr) -> Result<TcpStream, AppError> {
    #[cfg(windows)]
    if let std::net::IpAddr::V4(ip) = addr.ip()
        && crate::discovery::tailnet::is_tailscale_ipv4(ip)
    {
        let binding = crate::discovery::tailnet::windows::binding_for(ip).ok_or_else(|| {
            AppError::connection("No current Tailscale host route for this device")
        })?;
        let socket = tokio::net::TcpSocket::new_v4()?;
        socket
            .bind(SocketAddr::from((binding.local_ipv4, 0)))
            .map_err(|_| AppError::connection("Cannot bind the current Tailscale adapter"))?;
        let stream = socket.connect(addr).await?;
        if crate::discovery::tailnet::windows::binding_for(ip) != Some(binding) {
            return Err(AppError::connection(
                "Tailscale route changed during connection",
            ));
        }
        return Ok(stream);
    }
    Ok(TcpStream::connect(addr).await?)
}

/// The peer's listener address. `peer_ip` comes from discovery or the UI.
pub(crate) fn peer_address(peer_ip: &str) -> Result<SocketAddr, AppError> {
    format!("{peer_ip}:{TCP_PORT}")
        .parse()
        .map_err(|e: std::net::AddrParseError| AppError::invalid_input(e.to_string()))
}

/// Establish and verify a route before any transfer payload is sent.
pub(crate) async fn connect_to_peer(
    peer_ip: &str,
    my_uuid: &[u8; 16],
    expected_peer_uuid: &[u8; 16],
) -> Result<Connection, AppError> {
    connect_at(peer_address(peer_ip)?, my_uuid, expected_peer_uuid).await
}

pub(crate) async fn connect_at(
    addr: SocketAddr,
    my_uuid: &[u8; 16],
    expected_peer_uuid: &[u8; 16],
) -> Result<Connection, AppError> {
    time::timeout(Duration::from_secs(3), async {
        let stream = connect_stream(addr)
            .await
            .map_err(|e| AppError::connection(format!("Cannot connect to {addr}: {e}")))?;
        Connection::from_outgoing(stream, my_uuid, expected_peer_uuid).await
    })
    .await
    .map_err(|_| AppError::timeout(format!("Connection timeout to {addr}")))?
}

#[cfg(test)]
mod tests {
    use super::{Connection, MAX_CONTROL_FRAME_BYTES};
    use crate::test_support::tcp_pair;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test(flavor = "current_thread")]
    #[cfg(windows)]
    async fn tailnet_session_without_current_route_rejects_io() {
        use super::Message;
        use std::net::Ipv4Addr;

        let (stream, _peer) = tcp_pair().await;
        let mut connection = Connection::from_stream(stream);
        connection.tailnet_route = Some((Ipv4Addr::new(100, 64, 1, 1), None));
        assert!(connection.send_message(&Message::Done).await.is_err());
        assert!(connection.recv_message().await.is_err());
        assert!(connection.recv_raw(&mut [0; 8]).await.is_err());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn outgoing_handshake_rejects_unexpected_peer_uuid() {
        let (client, mut server) = tcp_pair().await;
        let my_uuid = [1u8; 16];
        let expected_peer_uuid = [2u8; 16];
        let unexpected_peer_uuid = [3u8; 16];

        let server_handshake = async {
            let mut received_uuid = [0u8; 16];
            server
                .read_exact(&mut received_uuid)
                .await
                .expect("read client identity");
            assert_eq!(received_uuid, my_uuid);
            server
                .write_all(&unexpected_peer_uuid)
                .await
                .expect("send server identity");
        };

        let (connection, ()) = tokio::join!(
            Connection::from_outgoing(client, &my_uuid, &expected_peer_uuid),
            server_handshake
        );
        let error = connection
            .err()
            .expect("identity mismatch should fail")
            .to_string();
        assert!(error.contains("Peer identity mismatch"), "{error}");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn truncated_control_payload_is_not_clean_eof() {
        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        let truncated_write = async {
            client
                .write_all(&10u32.to_be_bytes())
                .await
                .expect("write frame length");
            client
                .write_all(b"{}")
                .await
                .expect("write partial payload");
            client.shutdown().await.expect("close client stream");
        };

        let (message, ()) = tokio::join!(connection.recv_message(), truncated_write);
        let error = message
            .expect_err("truncated payload should fail")
            .to_string();
        assert!(error.contains("Truncated control frame payload"), "{error}");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn accepts_a_frame_of_exactly_the_maximum_length() {
        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        let send = async {
            let len = u32::try_from(MAX_CONTROL_FRAME_BYTES).expect("max fits u32");
            client
                .write_all(&len.to_be_bytes())
                .await
                .expect("write frame length");
            client
                .write_all(&vec![b'x'; MAX_CONTROL_FRAME_BYTES])
                .await
                .expect("write frame payload");
            client.shutdown().await.expect("close client stream");
        };

        let (message, ()) = tokio::join!(connection.recv_message(), send);
        // The length is accepted (not "too large"); the payload then fails to parse.
        let error = message.expect_err("payload is not valid JSON").to_string();
        assert!(error.contains("Invalid control message"), "{error}");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn rejects_a_frame_one_byte_over_the_maximum() {
        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        let send = async {
            let len = u32::try_from(MAX_CONTROL_FRAME_BYTES + 1).expect("max + 1 fits u32");
            client
                .write_all(&len.to_be_bytes())
                .await
                .expect("write frame length");
            client.shutdown().await.expect("close client stream");
        };

        let (message, ()) = tokio::join!(connection.recv_message(), send);
        let error = message
            .expect_err("oversized frame must be rejected")
            .to_string();
        assert!(error.contains("Control message too large"), "{error}");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn clean_eof_before_any_frame_is_not_an_error() {
        // Guards the discovery-probe case: a peer that connects and closes
        // without sending a control frame is a probe, not a failed transfer.
        let (client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        drop(client);

        let message = connection.recv_message().await.expect("clean EOF is Ok");
        assert!(message.is_none());
    }
}
