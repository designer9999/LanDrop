//! Probes: is a LanDrop device listening at an address, and who is it.

use std::net::SocketAddr;
use std::time::Duration;
use tokio::time;

use super::conn::{Connection, HandshakeSide, connect_stream, exchange_uuids, peer_address};
use super::frame::{Message, parse_caps};
use crate::error::AppError;

/// Open the LanDrop TCP handshake only and return the peer UUID.
pub(crate) async fn probe_peer_id(peer_ip: &str, my_uuid: &[u8; 16]) -> Result<String, AppError> {
    let addr = peer_address(peer_ip)?;

    time::timeout(Duration::from_millis(700), async {
        let mut stream = connect_stream(addr)
            .await
            .map_err(|e| AppError::connection(format!("Cannot connect to {addr}: {e}")))?;
        stream.set_nodelay(true)?;
        let peer_uuid = exchange_uuids(&mut stream, my_uuid, HandshakeSide::Initiator).await?;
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
pub(crate) async fn probe_peer_info(
    peer_ip: &str,
    my_uuid: &[u8; 16],
) -> Result<PeerInfo, AppError> {
    probe_peer_info_at(peer_address(peer_ip)?, my_uuid).await
}

async fn probe_peer_info_at(addr: SocketAddr, my_uuid: &[u8; 16]) -> Result<PeerInfo, AppError> {
    time::timeout(Duration::from_secs(3), async {
        let mut stream = connect_stream(addr).await?;
        let remote = exchange_uuids(&mut stream, my_uuid, HandshakeSide::Initiator).await?;
        let mut conn = Connection::from_stream(stream);
        conn.send_message(&Message::Discover).await?;
        match conn.recv_message().await? {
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
    use super::{Connection, Message};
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
                let (mut connection, _) = Connection::from_incoming(stream, &remote_uuid)
                    .await
                    .unwrap();
                assert!(matches!(
                    connection.recv_message().await.unwrap(),
                    Some(Message::Discover)
                ));
                connection
                    .send_message(&Message::Identity {
                        app: app.into(),
                        alias: "Colleague".into(),
                        device_type: "desktop".into(),
                        caps: vec!["ack".into(), "chat2".into()],
                    })
                    .await
                    .unwrap();
            };
            let (result, ()) = tokio::join!(super::probe_peer_info_at(address, &[1; 16]), server);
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
        let (result, ()) = tokio::join!(super::probe_peer_info_at(address, &[1; 16]), server);
        assert!(result.is_err());
    }
}
