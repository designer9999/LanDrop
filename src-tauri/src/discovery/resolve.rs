//! Finding a working route to a peer for a send: its known routes, best
//! first, then one /24 sweep, all within a deadline.

use std::net::Ipv4Addr;
use std::time::{Duration, Instant};
use tauri::AppHandle;

use super::lan_scan::{SweepMemory, find_peer_on_lan};
use super::registry::{DiscoveredPeer, PeerRegistry};
use super::{netif, tailnet};
use crate::error::AppError;
use crate::identity::normalize_uuid;
use crate::wire::conn::{self, Connection};
use crate::wire::probe;
use crate::wire::secure::Security;
use std::sync::Arc;

/// Upper bound for finding a route before a send. Two dead routes (3 s each)
/// and a full sweep (about 11 s) fit; with more dead routes the sweep is cut
/// short. Before, this phase had no bound.
const RESOLVE_PEER_DEADLINE: Duration = Duration::from_secs(20);

/// Addresses to try for a send, best first: the UI hint and the LAN route,
/// then the tailnet route (all as before), and last the unverified source
/// address of an inbound session.
fn send_route_candidates(
    peer: Option<&DiscoveredPeer>,
    hint: Option<&str>,
    is_current_lan: impl Fn(&str) -> bool,
    tailnet_usable: impl Fn(Ipv4Addr) -> bool,
) -> Vec<String> {
    let mut ips = peer.map(DiscoveredPeer::route_ips).unwrap_or_default();
    let inbound = peer.and_then(DiscoveredPeer::inbound_route);
    // Tailnet routes originate only from the platform inventory and
    // successful app probes. An arbitrary UI hint cannot authorize one. A hint
    // that repeats the inbound address (the UI learned it from this backend)
    // gets no priority from being a hint either.
    if let Some(ip) = hint.map(str::trim).filter(|ip| is_current_lan(ip))
        && inbound != Some(ip)
        && !ips.iter().any(|existing| existing == ip)
    {
        ips.insert(0, ip.to_string());
    }
    ips.retain(|ip| {
        if is_current_lan(ip) {
            return true;
        }
        let Ok(ip) = ip.parse() else {
            return false;
        };
        tailnet::is_tailscale_ipv4(ip) && tailnet_usable(ip)
    });
    ips.sort_by_key(|ip| ip.parse().is_ok_and(tailnet::is_tailscale_ipv4));
    // The claim behind this address was never verified: it comes after every
    // route discovery vouches for.
    if let Some(ip) = inbound
        && is_current_lan(ip)
        && !ips.iter().any(|existing| existing == ip)
    {
        ips.push(ip.to_string());
    }
    ips
}

pub(crate) fn peer_uuid_bytes(peer_id: &str) -> Result<[u8; 16], AppError> {
    uuid::Uuid::parse_str(peer_id.trim())
        .map(|uuid| *uuid.as_bytes())
        .map_err(|_| AppError::invalid_input(format!("Invalid peer ID: {peer_id}")))
}

fn invalid_peer_uuid() -> AppError {
    AppError::invalid_input("Invalid peer UUID")
}

/// Finds routes to peers for the send entry points of `LanService`.
pub(crate) struct RouteResolver {
    handle: AppHandle,
    registry: PeerRegistry,
    security: Option<Arc<Security>>,
    /// Peers a recent /24 sweep did not find
    sweeps: SweepMemory,
}

impl RouteResolver {
    pub(crate) fn new(
        handle: AppHandle,
        registry: PeerRegistry,
        security: Option<Arc<Security>>,
    ) -> Self {
        Self {
            handle,
            registry,
            security,
            sweeps: SweepMemory::default(),
        }
    }

    pub(crate) fn security(&self) -> Result<&Arc<Security>, AppError> {
        self.security.as_ref().ok_or(AppError::Security("Couldn't load LanDrop's encryption keys. Check app storage and restart. Transfers are blocked."))
    }

    /// Known capabilities, or one identity probe (cached) for peers found only
    /// by a UUID handshake, e.g. the /24 healer scan or an inbound session.
    pub(crate) async fn peer_caps(
        &self,
        peer_id: &str,
        hint: Option<&str>,
    ) -> Result<Vec<String>, AppError> {
        let expected = normalize_uuid(peer_id).ok_or_else(invalid_peer_uuid)?;
        if let Some(caps) = self.registry.known_caps(&expected).await {
            return Ok(caps);
        }
        let mut ips = self.resolve_peer_ips(&expected, hint).await;
        if ips.is_empty() {
            ips.extend(self.find_peer_on_lan(&expected).await);
        }
        for ip in ips {
            let Ok(info) = probe::probe_peer_info(&ip).await else {
                continue;
            };
            if normalize_uuid(&info.id).as_deref() != Some(expected.as_str()) {
                continue;
            }
            self.registry.set_caps(&expected, info.caps.clone()).await;
            return Ok(info.caps);
        }
        Err(AppError::peer_unreachable(peer_id))
    }

    /// A verified connection to the peer, found within `RESOLVE_PEER_DEADLINE`.
    pub(crate) async fn resolve_available_peer(
        &self,
        peer_id: &str,
        hint: Option<&str>,
    ) -> Result<Connection, AppError> {
        let expected = normalize_uuid(peer_id).ok_or_else(invalid_peer_uuid)?;
        let connecting = self.connect_to_available_peer(peer_id, &expected, hint);
        let Ok(connection) = tokio::time::timeout(RESOLVE_PEER_DEADLINE, connecting).await else {
            // Out of time, most likely in the sweep: do not start another one
            // for this peer straight away.
            self.sweeps.record_failure(&expected, Instant::now());
            return Err(AppError::peer_unreachable(peer_id));
        };
        connection
    }

    async fn connect_to_available_peer(
        &self,
        peer_id: &str,
        expected: &str,
        hint: Option<&str>,
    ) -> Result<Connection, AppError> {
        let security = self.security()?;
        let id = uuid::Uuid::parse_str(expected).map_err(|_| invalid_peer_uuid())?;
        let ips = self.resolve_peer_ips(expected, hint).await;
        let mut security_error = None;
        for ip in ips {
            let checked_at = std::time::Instant::now();
            match security.connect(conn::peer_address(&ip)?, id).await {
                Ok(connection) => {
                    self.registry.confirm_route(expected, &ip).await;
                    return Ok(connection);
                }
                // Another route may still reach the right pinned key. Never
                // retry as plaintext or hide a mismatch behind "offline".
                Err(error @ AppError::Security(_)) => security_error = Some(error),
                Err(_) => self.registry.forget_route(expected, &ip, checked_at).await,
            }
        }
        if let Some(error) = security_error {
            return Err(error);
        }
        let ip = self
            .find_peer_on_lan(expected)
            .await
            .ok_or_else(|| AppError::peer_unreachable(peer_id))?;
        security.connect(conn::peer_address(&ip)?, id).await
    }

    async fn resolve_peer_ips(&self, peer_id: &str, peer_ip_hint: Option<&str>) -> Vec<String> {
        let normalized = normalize_uuid(peer_id).unwrap_or_else(|| peer_id.to_string());
        self.registry
            .read(&normalized, |peer| {
                send_route_candidates(peer, peer_ip_hint, netif::is_current_lan_peer_ip, |ip| {
                    #[cfg(target_os = "windows")]
                    {
                        tailnet::windows::binding_for(ip).is_some()
                    }
                    #[cfg(not(target_os = "windows"))]
                    {
                        let _ = ip;
                        true
                    }
                })
            })
            .await
    }

    async fn find_peer_on_lan(&self, peer_id: &str) -> Option<String> {
        find_peer_on_lan(&self.handle, &self.registry, &self.sweeps, peer_id).await
    }
}

#[cfg(test)]
mod tests {
    use super::send_route_candidates;
    use crate::discovery::registry::DiscoveredPeer;
    use std::collections::HashMap;

    const PEER: &str = "550e8400-e29b-41d4-a716-446655440000";

    fn candidates(peer: Option<&DiscoveredPeer>, hint: Option<&str>) -> Vec<String> {
        send_route_candidates(peer, hint, |ip| ip.starts_with("192.168.1."), |_| true)
    }

    #[test]
    fn inbound_address_is_the_last_route_tried_even_when_the_ui_hints_at_it() {
        // Verified on the LAN and on the tailnet; then some host on the LAN
        // opens a session claiming this peer's id.
        let mut peer = DiscoveredPeer::new(
            PEER.into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        );
        peer.observe_route("100.100.1.2");
        peer.observe_inbound("192.168.1.66");
        assert_eq!(
            candidates(Some(&peer), None),
            ["192.168.1.2", "100.100.1.2", "192.168.1.66"]
        );
        // The UI may have learned that address from an earlier event: as a
        // hint it still must not jump the queue.
        assert_eq!(
            candidates(Some(&peer), Some("192.168.1.66")),
            ["192.168.1.2", "100.100.1.2", "192.168.1.66"]
        );
        // An ordinary hint keeps its place in front, as before.
        assert_eq!(
            candidates(Some(&peer), Some(" 192.168.1.9 ")),
            ["192.168.1.9", "192.168.1.2", "100.100.1.2", "192.168.1.66"]
        );
        // Off-LAN addresses are never candidates, whatever their source.
        peer.observe_inbound("10.9.9.9");
        assert_eq!(
            candidates(Some(&peer), Some("10.1.1.1")),
            ["192.168.1.2", "100.100.1.2"]
        );

        // Known only from an inbound session: that address is all there is.
        let mut peers = HashMap::new();
        let (stranger, _) =
            crate::discovery::registry::register_inbound_peer(&mut peers, PEER, "192.168.1.66");
        assert_eq!(candidates(Some(&stranger), None), ["192.168.1.66"]);
        assert_eq!(
            candidates(Some(&stranger), Some("192.168.1.66")),
            ["192.168.1.66"]
        );
        assert_eq!(candidates(None, Some("192.168.1.9")), ["192.168.1.9"]);
        assert!(candidates(None, None).is_empty());
    }
}
