//! Probes: is a LanDrop device listening at an address, and who is it.

use std::net::SocketAddr;
use std::time::Duration;
use tokio::time;

use super::conn::{connect_stream, peer_address, read_frame};
use super::frame::{Message, encode_frame, parse_caps};
use crate::error::AppError;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// No client identity is needed for a discovery request. Old listeners
/// still return a UUID to this probe, so we can give an upgrade message.
pub(super) const PROBE: &[u8; 16] = b"LanDrop probe v3";

async fn query_id(stream: &mut TcpStream) -> Result<[u8; 16], AppError> {
    stream.write_all(PROBE).await?;
    let mut id = [0; 16];
    stream.read_exact(&mut id).await?;
    Ok(id)
}

/// Open the LanDrop TCP handshake only and return the peer UUID.
pub(crate) async fn probe_peer_id(peer_ip: &str) -> Result<String, AppError> {
    let addr = peer_address(peer_ip)?;

    time::timeout(Duration::from_millis(700), async {
        let mut stream = connect_stream(addr)
            .await
            .map_err(|e| AppError::connection(format!("Cannot connect to {addr}: {e}")))?;
        stream.set_nodelay(true)?;
        let peer_uuid = query_id(&mut stream).await?;
        Ok(uuid::Uuid::from_bytes(peer_uuid).to_string())
    })
    .await
    .map_err(|_| AppError::timeout(format!("Probe timeout to {addr}")))?
}

/// Application identity returned by a discovery probe.
#[derive(Debug, Clone)]
pub(crate) struct PeerInfo {
    pub(crate) id: String,
    pub(crate) alias: String,
    pub(crate) device_type: String,
    pub(crate) caps: Vec<String>,
}

/// Confirm that a tailnet node actually runs LanDrop, including its application
/// response rather than treating arbitrary UUID-shaped bytes as discovery.
pub(crate) async fn probe_peer_info(peer_ip: &str) -> Result<PeerInfo, AppError> {
    probe_peer_info_at(peer_address(peer_ip)?).await
}

async fn probe_peer_info_at(addr: SocketAddr) -> Result<PeerInfo, AppError> {
    time::timeout(Duration::from_secs(3), async {
        let mut stream = connect_stream(addr).await?;
        let remote = query_id(&mut stream).await?;
        stream.write_all(&encode_frame(&Message::Discover)?).await?;
        match read_frame(&mut stream).await? {
            Some(Message::Identity {
                app,
                alias,
                device_type,
                caps,
            }) if app == "LanDrop" => Ok(PeerInfo {
                id: uuid::Uuid::from_bytes(remote).to_string(),
                alias: crate::identity::sanitize_alias(&alias),
                device_type,
                caps: parse_caps(&caps.join(",")),
            }),
            _ => Err(AppError::protocol("Peer did not identify as LanDrop")),
        }
    })
    .await
    .map_err(|_| AppError::timeout(format!("LanDrop discovery timed out at {addr}")))?
}

#[cfg(test)]
mod tests {
    use super::Message;
    use crate::test_support::TestDevice;
    use crate::wire::secure::Incoming;
    use std::net::Ipv4Addr;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test(flavor = "current_thread")]
    async fn discovery_requires_landrop_application_response() {
        for app in ["LanDrop", "OtherService"] {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let address = listener.local_addr().unwrap();
            let remote_uuid = [2; 16];
            let server = async {
                let (stream, _) = listener.accept().await.unwrap();
                let remote = TestDevice::new(uuid::Uuid::from_bytes(remote_uuid));
                let Incoming::Discovery(mut stream) = remote.security.accept(stream).await.unwrap()
                else {
                    panic!("expected discovery")
                };
                stream
                    .write_all(
                        &super::encode_frame(&Message::Identity {
                            app: app.into(),
                            alias: "Colleague".into(),
                            device_type: "desktop".into(),
                            caps: vec!["ack".into(), "chat2".into()],
                        })
                        .unwrap(),
                    )
                    .await
                    .unwrap();
            };
            let (result, ()) = tokio::join!(super::probe_peer_info_at(address), server);
            if app == "LanDrop" {
                let info = result.unwrap();
                assert_eq!(info.id, uuid::Uuid::from_bytes(remote_uuid).to_string());
                assert_eq!(info.alias, "Colleague");
                assert_eq!(info.device_type, "desktop");
                assert_eq!(info.caps, vec!["ack", "chat2"]);
            } else {
                assert!(result.is_err());
            }
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn discovery_rejects_uuid_only_services() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut sender = [0; 16];
            stream.read_exact(&mut sender).await.unwrap();
            stream.write_all(&[2; 16]).await.unwrap();
        };
        let (result, ()) = tokio::join!(super::probe_peer_info_at(address), server);
        assert!(result.is_err());
    }
}
