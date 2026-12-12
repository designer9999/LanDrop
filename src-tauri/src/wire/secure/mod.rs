//! One transport gate for LAN, Tailscale and retries. Only discovery can
//! speak on a bare socket. Transfer data always requires a pinned TLS session.
mod keys;
mod tls;
mod trust;

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::rustls::pki_types::ServerName;
use uuid::Uuid;

use super::conn::{Connection, connect_stream};
use super::frame::{Message, encode_frame};
use super::probe::PROBE;
use crate::error::AppError;
pub(crate) use keys::KEY_FILE;
use tls::{Channel, Tls};
use trust::Pins;

pub(crate) const PRIVATE_DIR: &str = "landrop-private-identity-v1";
const TRUST_FILE: &str = "peers-v1.json";
const TRANSFER: &[u8; 16] = b"LanDrop TLS v3\r\n";
const INCOMPATIBLE: AppError = AppError::Security(
    "Couldn't establish an encrypted connection. Update LanDrop on both devices and try again.",
);
const BLOCKED: AppError = AppError::Security(
    "The other device couldn't confirm the saved encryption key. Transfer blocked.",
);

pub(crate) struct Security {
    id: Uuid,
    tls: Tls,
    pins: Arc<Pins>,
}

pub(crate) enum Incoming {
    Closed,
    Discovery(TcpStream),
    Transfer(Connection, String),
}

impl Security {
    pub(crate) fn open(data_dir: &Path, id: Uuid) -> Result<Arc<Self>, AppError> {
        let dir = data_dir.join(PRIVATE_DIR);
        let (tls, created) = keys::open(&dir)?;
        let pins = Pins::load(dir.join(TRUST_FILE), id, tls.key, created)?;
        Ok(Arc::new(Self { id, tls, pins }))
    }

    pub(crate) async fn forget(&self, id: Uuid) -> Result<(), AppError> {
        self.pins.forget(id).await
    }

    pub(crate) async fn connect(
        &self,
        addr: SocketAddr,
        peer: Uuid,
    ) -> Result<Connection, AppError> {
        timeout(Duration::from_secs(5), async {
            let mut stream = connect_stream(addr).await?;
            stream.set_nodelay(true)?;
            stream.write_all(TRANSFER).await?;
            // Only a routing hint. RFC 7250 keys have no DNS name. SNI is off.
            let name = ServerName::IpAddress(addr.ip().into());
            let mut channel: Channel = self
                .tls
                .client
                .connect(name, stream)
                .await
                .map_err(|_| INCOMPATIBLE)?
                .into();
            let key = tls::remote_key(&channel)?;
            let known = self.pins.check(peer, key)?;
            let mut receiver = [0; 16];
            channel.read_exact(&mut receiver).await?;
            if receiver != *peer.as_bytes() {
                return Err(AppError::connection("Peer identity mismatch"));
            }
            // Authenticate both UUIDs inside TLS. Neither party releases any
            // user payload before both sides have committed their binding.
            channel.write_all(self.id.as_bytes()).await?;
            channel.write_all(&receiver).await?;
            channel.flush().await?;
            if channel.read_u8().await? != 1 {
                return Err(BLOCKED);
            }
            let lease = match known {
                Some(lease) => lease,
                None => self.pins.remember(peer, key).await?,
            };
            Connection::authenticated(channel, lease)
        })
        .await
        .map_err(|_| AppError::timeout("Encrypted connection timed out"))?
    }

    pub(crate) async fn accept(&self, mut stream: TcpStream) -> Result<Incoming, AppError> {
        timeout(Duration::from_secs(5), async {
            stream.set_nodelay(true)?;
            let mut prefix = [0; 16];
            stream.read_exact(&mut prefix).await?;
            if &prefix == PROBE {
                stream.write_all(self.id.as_bytes()).await?;
                // A probe may finish here or request public discovery data.
                // Only the one exact frame can pass. No untrusted length or
                // unencrypted JSON is processed by the receiving application.
                if stream.peek(&mut [0]).await? == 0 {
                    return Ok(Incoming::Closed);
                }
                let expected = encode_frame(&Message::Discover)?;
                let mut bytes = vec![0; expected.len()];
                stream.read_exact(&mut bytes).await?;
                if bytes != expected {
                    return Err(INCOMPATIBLE);
                }
                return Ok(Incoming::Discovery(stream));
            }
            // Never echo a UUID to a v2 sender. It would start sending
            // plaintext immediately after receiving the expected UUID.
            if &prefix != TRANSFER {
                return Ok(Incoming::Closed);
            }
            let mut channel: Channel = self
                .tls
                .server
                .accept(stream)
                .await
                .map_err(|_| INCOMPATIBLE)?
                .into();
            let key = tls::remote_key(&channel)?;
            channel.write_all(self.id.as_bytes()).await?;
            channel.flush().await?;
            let mut sender = [0; 16];
            let mut recipient = [0; 16];
            channel.read_exact(&mut sender).await?;
            channel.read_exact(&mut recipient).await?;
            if recipient != *self.id.as_bytes() {
                return Err(INCOMPATIBLE);
            }
            let peer = Uuid::from_bytes(sender);
            let lease = match self.pins.check(peer, key) {
                Ok(Some(lease)) => Ok(lease),
                Ok(None) => self.pins.remember(peer, key).await,
                Err(e) => Err(e),
            };
            channel.write_u8(u8::from(lease.is_ok())).await?;
            channel.flush().await?;
            Ok(Incoming::Transfer(
                Connection::authenticated(channel, lease?)?,
                peer.to_string(),
            ))
        })
        .await
        .map_err(|_| AppError::timeout("Incoming handshake timed out"))?
    }
}

#[cfg(test)]
mod tests;
