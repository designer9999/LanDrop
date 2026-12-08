//! The peers this device can reach and the routes to each of them.
//!
//! `PeerRegistry` owns the map. A change the frontend has to see is made
//! through one of its methods, which also emits `lan_peer_discovered` or
//! `lan_peer_lost`. Two callers still decide themselves when to emit: the LAN
//! scan, which announces a peer after asking for its identity (`announce`),
//! and the tailnet discovery loop (`tailnet_loop_map`).

use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Instant;
use tauri::AppHandle;
use tokio::sync::Mutex;

use super::tailnet;
use crate::error::AppError;
use crate::events;
use crate::identity::{normalize_uuid, short_id};
use crate::wire::frame::TCP_PORT;
use crate::wire::probe::PeerInfo;

/// Peers known only from inbound sessions. Every such session may claim a
/// fresh random UUID, so their number is capped and the oldest is dropped.
const MAX_INBOUND_ONLY_PEERS: usize = 64;

/// A device this one can reach, with every route to it. The frontend sees it
/// as `events::PeerDiscovered`.
#[derive(Clone, Debug)]
pub(crate) struct DiscoveredPeer {
    pub(crate) id: String,
    pub(crate) alias: String,
    pub(crate) device_type: String,
    pub(crate) ip: String,
    pub(crate) port: u16,
    pub(crate) network: String,
    pub(crate) lan_ip: Option<String>,
    pub(crate) tailscale_ip: Option<String>,
    /// Protocol capabilities (`ack`, `chat2`). Empty for 1.8.x peers and for
    /// peers whose capabilities are not known yet (see `caps_known`).
    pub(crate) caps: Vec<String>,
    /// False for peers found only by a UUID handshake (healer scan, inbound
    /// session); an identity probe fills `caps` on first need.
    caps_known: bool,
    lan_seen: Option<Instant>,
    tailscale_seen: Option<Instant>,
    /// LAN address seen only as the source of an inbound session that claimed
    /// this id. Nothing verified it, so it is tried after every discovery
    /// route and never replaces one.
    inbound_ip: Option<String>,
    /// Last inbound session from this peer.
    inbound_seen: Option<Instant>,
    /// True until a discovery path (verified mDNS record, LAN scan, tailnet
    /// probe, or a successful outgoing connection) has confirmed this peer.
    inbound_only: bool,
}

impl DiscoveredPeer {
    pub(crate) fn new(id: String, alias: String, device_type: String, ip: String) -> Self {
        let mut peer = Self {
            id,
            alias,
            device_type,
            ip: String::new(),
            port: TCP_PORT,
            network: String::new(),
            lan_ip: None,
            tailscale_ip: None,
            caps: Vec::new(),
            caps_known: false,
            lan_seen: None,
            tailscale_seen: None,
            inbound_ip: None,
            inbound_seen: None,
            inbound_only: false,
        };
        peer.observe_route(&ip);
        peer
    }

    /// A peer first seen as the sender of an inbound session.
    fn from_inbound(id: String, ip: &str) -> Self {
        let alias = format!("Device-{}", short_id(&id));
        let mut peer = Self {
            id,
            alias,
            device_type: "desktop".into(),
            ip: String::new(),
            port: TCP_PORT,
            network: String::new(),
            lan_ip: None,
            tailscale_ip: None,
            caps: Vec::new(),
            caps_known: false,
            lan_seen: None,
            tailscale_seen: None,
            inbound_ip: None,
            inbound_seen: None,
            inbound_only: true,
        };
        peer.observe_inbound(ip);
        peer
    }

    /// Capabilities learned from mDNS TXT or an identity response.
    pub(crate) fn set_caps(&mut self, caps: Vec<String>) {
        self.caps = caps;
        self.caps_known = true;
    }

    /// `None` until capabilities have been learned from TXT or identity.
    pub(crate) fn known_caps(&self) -> Option<&[String]> {
        self.caps_known.then_some(self.caps.as_slice())
    }

    /// A route learned from discovery: a verified mDNS record, a LAN scan or
    /// tailnet probe, or a successful outgoing connection.
    pub(crate) fn observe_route(&mut self, ip: &str) {
        if ip.parse().is_ok_and(tailnet::is_tailscale_ipv4) {
            self.tailscale_ip = Some(ip.to_string());
            self.tailscale_seen = Some(Instant::now());
        } else {
            self.lan_ip = Some(ip.to_string());
            self.lan_seen = Some(Instant::now());
            if self.inbound_ip.as_deref() == Some(ip) {
                self.inbound_ip = None;
            }
        }
        self.inbound_only = false;
        self.select_preferred_route();
    }

    /// The source address of an inbound session that claimed this peer's id.
    /// The claim is not authenticated, so a LAN address is only remembered as
    /// a fallback: it never displaces or outranks a discovery route. Tailnet
    /// sources are recorded as before; their admission already tied the
    /// address to the tailnet.
    pub(crate) fn observe_inbound(&mut self, ip: &str) {
        self.inbound_seen = Some(Instant::now());
        if ip.parse().is_ok_and(tailnet::is_tailscale_ipv4) {
            self.tailscale_ip = Some(ip.to_string());
            self.tailscale_seen = Some(Instant::now());
        } else if self.lan_ip.as_deref() != Some(ip) {
            self.inbound_ip = Some(ip.to_string());
        }
        self.select_preferred_route();
    }

    /// The unverified fallback route, if any.
    pub(crate) fn inbound_route(&self) -> Option<&str> {
        self.inbound_ip.as_deref()
    }

    fn select_preferred_route(&mut self) {
        if let Some(ip) = &self.lan_ip {
            self.ip = ip.clone();
            self.network = "lan".into();
        } else if let Some(ip) = &self.tailscale_ip {
            self.ip = ip.clone();
            self.network = "tailscale".into();
        } else if let Some(ip) = &self.inbound_ip {
            self.ip = ip.clone();
            self.network = "lan".into();
        } else {
            self.ip.clear();
        }
    }

    /// Routes learned from discovery, best first.
    pub(crate) fn route_ips(&self) -> Vec<String> {
        self.lan_ip
            .iter()
            .chain(self.tailscale_ip.iter())
            .cloned()
            .collect()
    }

    /// Every address the route monitor should keep checking.
    fn monitored_ips(&self) -> Vec<String> {
        let mut ips = self.route_ips();
        ips.extend(self.inbound_ip.iter().cloned());
        ips
    }

    pub(crate) fn forget_route_before(&mut self, ip: &str, checked_at: Instant) {
        if self.inbound_ip.as_deref() == Some(ip)
            && self.inbound_seen.is_none_or(|seen| seen <= checked_at)
        {
            self.inbound_ip = None;
        }
        if self.lan_ip.as_deref() == Some(ip) && self.lan_seen.is_none_or(|seen| seen <= checked_at)
        {
            self.lan_ip = None;
            self.lan_seen = None;
        }
        if self.tailscale_ip.as_deref() == Some(ip)
            && self.tailscale_seen.is_none_or(|seen| seen <= checked_at)
        {
            self.tailscale_ip = None;
            self.tailscale_seen = None;
        }
        self.select_preferred_route();
    }

    /// Inventory revocation is authoritative, independent of last probe time.
    pub(super) fn retain_tailnet_route(&mut self, eligible: &HashSet<Ipv4Addr>) -> bool {
        if self
            .tailscale_ip
            .as_ref()
            .is_some_and(|ip| ip.parse().map_or(true, |ip| !eligible.contains(&ip)))
        {
            self.tailscale_ip = None;
            self.tailscale_seen = None;
            self.select_preferred_route();
            return true;
        }
        false
    }
}

/// Record the sender of an inbound session. Returns the peer as it now stands
/// and the ids dropped to keep peers known only from inbound sessions within
/// `MAX_INBOUND_ONLY_PEERS` (least recently heard from first).
pub(crate) fn register_inbound_peer(
    peers: &mut HashMap<String, DiscoveredPeer>,
    sender_id: &str,
    sender_ip: &str,
) -> (DiscoveredPeer, Vec<String>) {
    let mut evicted = Vec::new();
    while !peers.contains_key(sender_id)
        && peers.values().filter(|peer| peer.inbound_only).count() >= MAX_INBOUND_ONLY_PEERS
    {
        let Some(oldest) = peers
            .values()
            .filter(|peer| peer.inbound_only)
            .min_by_key(|peer| peer.inbound_seen)
            .map(|peer| peer.id.clone())
        else {
            break;
        };
        peers.remove(&oldest);
        evicted.push(oldest);
    }
    let peer = peers
        .entry(sender_id.to_string())
        .or_insert_with(|| DiscoveredPeer::from_inbound(sender_id.to_string(), sender_ip));
    peer.observe_inbound(sender_ip);
    (peer.clone(), evicted)
}

/// Where the registry reports what the frontend has to know.
pub(crate) trait PeerEvents: Send + Sync {
    /// A peer appeared, or what is known about it changed.
    fn discovered(&self, peer: &DiscoveredPeer);
    /// The peer has no route left.
    fn lost(&self, id: &str);
}

impl PeerEvents for AppHandle {
    fn discovered(&self, peer: &DiscoveredPeer) {
        events::peer_discovered(self, peer);
    }

    fn lost(&self, id: &str) {
        events::peer_lost(self, id);
    }
}

type PeerMap = HashMap<String, DiscoveredPeer>;

/// Every discovered peer, keyed by device UUID. Clones share one map.
#[derive(Clone)]
pub(crate) struct PeerRegistry {
    peers: Arc<Mutex<PeerMap>>,
    events: Arc<dyn PeerEvents>,
}

impl PeerRegistry {
    pub(crate) fn new(events: impl PeerEvents + 'static) -> Self {
        Self {
            peers: Arc::new(Mutex::new(HashMap::new())),
            events: Arc::new(events),
        }
    }

    /// The map itself, for the tailnet discovery loop only. That loop is
    /// frozen at the owner's request: it still locks the map, changes it and
    /// emits the events on its own. Nothing else may use this.
    pub(super) fn tailnet_loop_map(&self) -> Arc<Mutex<PeerMap>> {
        self.peers.clone()
    }

    /// Look at one peer under the lock.
    pub(super) async fn read<R>(
        &self,
        id: &str,
        read: impl FnOnce(Option<&DiscoveredPeer>) -> R,
    ) -> R {
        read(self.peers.lock().await.get(id))
    }

    /// The peer's capabilities, once TXT or an identity response told them.
    pub(super) async fn known_caps(&self, id: &str) -> Option<Vec<String>> {
        self.read(id, |peer| {
            peer.and_then(|peer| peer.known_caps().map(<[String]>::to_vec))
        })
        .await
    }

    /// Every address the route monitor should keep checking, with its peer.
    pub(super) async fn monitored_routes(&self) -> Vec<(String, String)> {
        self.peers
            .lock()
            .await
            .values()
            .flat_map(|peer| {
                peer.monitored_ips()
                    .into_iter()
                    .map(|ip| (peer.id.clone(), ip))
            })
            .collect()
    }

    /// A peer whose identity and route a probe confirmed: add it or bring it
    /// up to date, and tell the frontend.
    pub(super) async fn upsert(&self, identity: PeerInfo, ip: &str) {
        let PeerInfo {
            id,
            alias,
            device_type,
            caps,
        } = identity;
        let mut peers = self.peers.lock().await;
        let peer = peers.entry(id.clone()).or_insert_with(|| {
            DiscoveredPeer::new(id, alias.clone(), device_type.clone(), ip.to_string())
        });
        peer.alias = alias;
        peer.device_type = device_type;
        peer.set_caps(caps);
        peer.observe_route(ip);
        let peer = peer.clone();
        drop(peers);

        self.events.discovered(&peer);
    }

    /// A UUID handshake answered at `ip`: record the route under a
    /// placeholder name. Nothing is announced yet, because the caller may
    /// learn the peer's identity first (see `announce`). Returns the peer as
    /// it now stands and whether its LAN address changed.
    pub(super) async fn observe_handshake(&self, id: &str, ip: &str) -> (DiscoveredPeer, bool) {
        let mut peers = self.peers.lock().await;
        let changed = peers
            .get(id)
            .is_none_or(|peer| peer.lan_ip.as_deref() != Some(ip));
        let peer = peers.entry(id.to_string()).or_insert_with(|| {
            DiscoveredPeer::new(
                id.to_string(),
                format!("Device-{}", short_id(id)),
                "desktop".into(),
                ip.to_string(),
            )
        });
        peer.observe_route(ip);
        (peer.clone(), changed)
    }

    /// Name and capabilities from an identity response, for a peer that is
    /// still known. Not announced (see `observe_handshake`).
    pub(super) async fn learn_identity(&self, identity: PeerInfo) -> Option<DiscoveredPeer> {
        let mut peers = self.peers.lock().await;
        let entry = peers.get_mut(&identity.id)?;
        entry.alias = identity.alias;
        entry.device_type = identity.device_type;
        entry.set_caps(identity.caps);
        Some(entry.clone())
    }

    /// Tell the frontend about `peer` as the caller last saw it.
    pub(super) fn announce(&self, peer: &DiscoveredPeer) {
        self.events.discovered(peer);
    }

    /// Capabilities learned for a known peer.
    pub(super) async fn set_caps(&self, id: &str, caps: Vec<String>) {
        let mut peers = self.peers.lock().await;
        if let Some(peer) = peers.get_mut(id) {
            peer.set_caps(caps);
            self.events.discovered(peer);
        }
    }

    /// A route that an outgoing connection or a sweep for this peer just
    /// proved. Peers that are not known are not created here.
    pub(super) async fn confirm_route(&self, peer_id: &str, ip: &str) {
        let normalized = normalize_uuid(peer_id).unwrap_or_else(|| peer_id.to_string());
        let mut peers = self.peers.lock().await;
        #[cfg(target_os = "windows")]
        if ip.parse().is_ok_and(|ip| {
            tailnet::is_tailscale_ipv4(ip) && tailnet::windows::binding_for(ip).is_none()
        }) {
            return;
        }
        if let Some(peer) = peers.get_mut(&normalized) {
            peer.observe_route(ip);
            self.events.discovered(peer);
        }
    }

    /// A probe of `ip` started at `checked_at` failed: forget that route
    /// unless it was seen again since. A peer without any route left is lost.
    pub(super) async fn forget_route(&self, id: &str, ip: &str, checked_at: Instant) {
        let mut peers = self.peers.lock().await;
        let Some(peer) = peers.get_mut(id) else {
            return;
        };
        peer.forget_route_before(ip, checked_at);
        if peer.ip.is_empty() {
            peers.remove(id);
            self.events.lost(id);
        } else {
            self.events.discovered(peer);
        }
    }

    /// Record the sender of an inbound session so that a reply can reach it,
    /// and tell the frontend. `admit` runs with the registry locked and can
    /// still refuse the session; then nothing is recorded.
    pub(crate) async fn record_inbound(
        &self,
        sender_id: &str,
        sender_ip: &str,
        admit: impl FnOnce() -> Result<(), AppError>,
    ) -> Result<DiscoveredPeer, AppError> {
        let mut peers = self.peers.lock().await;
        admit()?;
        let (peer, evicted) = register_inbound_peer(&mut peers, sender_id, sender_ip);
        drop(peers);
        for id in evicted {
            self.events.lost(&id);
        }
        // Always emit the peer to the frontend on inbound traffic.
        // This rehydrates the UI if discovery is stale or the user removed the chip locally.
        self.events.discovered(&peer);
        Ok(peer)
    }

    /// Discovery stopped: every peer is lost.
    pub(crate) async fn clear(&self) {
        let mut peers = self.peers.lock().await;
        for id in peers.keys() {
            self.events.lost(id);
        }
        peers.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn known_peer() -> DiscoveredPeer {
        DiscoveredPeer::new(
            "550e8400-e29b-41d4-a716-446655440000".into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        )
    }

    #[test]
    fn inbound_session_cannot_displace_or_outrank_a_discovery_route() {
        // A LAN host claims a known peer's id from another address.
        let mut peer = known_peer();
        peer.observe_inbound("192.168.1.66");
        assert_eq!(
            peer.ip, "192.168.1.2",
            "sends still go to the verified route"
        );
        assert_eq!(peer.lan_ip.as_deref(), Some("192.168.1.2"));
        assert_eq!(peer.route_ips(), ["192.168.1.2"]);
        assert_eq!(peer.inbound_route(), Some("192.168.1.66"));

        // The fallback is used only once discovery has no route left.
        peer.forget_route_before("192.168.1.2", std::time::Instant::now());
        assert_eq!(peer.ip, "192.168.1.66");
        assert_eq!(peer.network, "lan");
        assert_eq!(peer.lan_ip, None, "nothing verified that address");

        // A verified probe of that address makes it a discovery route.
        peer.observe_route("192.168.1.66");
        assert_eq!(peer.lan_ip.as_deref(), Some("192.168.1.66"));
        assert_eq!(peer.inbound_route(), None);

        // A tailnet-verified peer is not rerouted to a LAN host either.
        let mut remote = DiscoveredPeer::new(
            "device-id".into(),
            "Friend".into(),
            "desktop".into(),
            "100.100.1.2".into(),
        );
        remote.observe_inbound("192.168.1.66");
        assert_eq!(remote.ip, "100.100.1.2");
        assert_eq!(remote.network, "tailscale");

        // An inbound session from the verified address changes nothing.
        let mut same = known_peer();
        same.observe_inbound("192.168.1.2");
        assert_eq!(same.inbound_route(), None);
        assert_eq!(same.route_ips(), ["192.168.1.2"]);

        // A dead fallback is forgotten like any other route.
        let mut stranger = DiscoveredPeer::from_inbound("device-id".into(), "192.168.1.66");
        assert_eq!(stranger.ip, "192.168.1.66");
        assert!(stranger.route_ips().is_empty());
        stranger.forget_route_before("192.168.1.66", std::time::Instant::now());
        assert!(stranger.ip.is_empty());
    }

    #[test]
    fn peers_known_only_from_inbound_sessions_are_bounded() {
        let mut peers = HashMap::new();
        let known = known_peer();
        peers.insert(known.id.clone(), known.clone());
        let id = |index: usize| format!("00000000-0000-4000-8000-{index:012}");

        let mut evicted = Vec::new();
        for index in 0..MAX_INBOUND_ONLY_PEERS + 10 {
            let (peer, dropped) = register_inbound_peer(&mut peers, &id(index), "192.168.1.66");
            assert_eq!(peer.id, id(index));
            assert_eq!(peer.alias, format!("Device-{}", &id(index)[..8]));
            evicted.extend(dropped);
        }
        assert_eq!(peers.len(), MAX_INBOUND_ONLY_PEERS + 1);
        assert!(
            peers.contains_key(&known.id),
            "discovered peers are never evicted"
        );
        // The oldest claims went first.
        assert_eq!(evicted, (0..10).map(id).collect::<Vec<_>>());
        assert!(peers.contains_key(&id(MAX_INBOUND_ONLY_PEERS + 9)));

        // A sender that is already known evicts nobody.
        let (_, dropped) = register_inbound_peer(&mut peers, &known.id, "192.168.1.66");
        assert!(dropped.is_empty());
        let (_, dropped) = register_inbound_peer(&mut peers, &id(20), "192.168.1.66");
        assert!(dropped.is_empty());
        assert_eq!(peers.len(), MAX_INBOUND_ONLY_PEERS + 1);

        // Once discovery confirms a peer it no longer counts against the cap.
        peers
            .get_mut(&id(20))
            .unwrap()
            .observe_route("192.168.1.20");
        let (_, dropped) = register_inbound_peer(&mut peers, &id(999), "192.168.1.66");
        assert!(dropped.is_empty());
        assert_eq!(peers.len(), MAX_INBOUND_ONLY_PEERS + 2);
    }

    #[test]
    fn same_device_merges_routes_and_prefers_lan_in_either_discovery_order() {
        for routes in [
            ["100.100.1.2", "192.168.1.2"],
            ["192.168.1.2", "100.100.1.2"],
        ] {
            let mut peer = DiscoveredPeer::new(
                "device-id".into(),
                "Colleague".into(),
                "desktop".into(),
                routes[0].into(),
            );
            peer.observe_route(routes[1]);
            assert_eq!(peer.route_ips(), ["192.168.1.2", "100.100.1.2"]);
            assert_eq!(peer.ip, "192.168.1.2");
            assert_eq!(peer.network, "lan");
            assert_eq!(peer.id, "device-id");
        }
    }

    #[test]
    fn losing_lan_preserves_tailnet_then_last_route_expires() {
        let mut peer = DiscoveredPeer::new(
            "device-id".into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        );
        peer.observe_route("100.100.1.2");
        peer.forget_route_before("192.168.1.2", std::time::Instant::now());
        assert_eq!(peer.network, "tailscale");
        assert_eq!(peer.ip, "100.100.1.2");
        assert_eq!(peer.lan_ip, None);
        peer.forget_route_before("100.100.1.2", std::time::Instant::now());
        assert!(peer.ip.is_empty());
        assert!(peer.route_ips().is_empty());
    }

    #[test]
    fn inventory_revocation_preserves_lan_and_never_creates_visible_peers() {
        let mut peer = DiscoveredPeer::new(
            "device-id".into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        );
        peer.observe_route("100.100.1.2");
        let eligible = std::collections::HashSet::from([Ipv4Addr::new(100, 100, 1, 2)]);
        assert!(!peer.retain_tailnet_route(&eligible));
        assert!(peer.retain_tailnet_route(&std::collections::HashSet::new()));
        assert_eq!(peer.ip, "192.168.1.2");
        assert_eq!(peer.network, "lan");
        assert!(peer.tailscale_ip.is_none());
        assert!(!peer.retain_tailnet_route(&eligible));
        assert!(peer.tailscale_ip.is_none());
        peer.forget_route_before("192.168.1.2", std::time::Instant::now());
        peer.observe_route("100.100.1.2");
        assert!(peer.retain_tailnet_route(&std::collections::HashSet::new()));
        assert!(peer.ip.is_empty());
    }

    #[test]
    fn stale_probe_result_does_not_remove_a_newly_rediscovered_route() {
        let mut peer = DiscoveredPeer::new(
            "device-id".into(),
            "Colleague".into(),
            "desktop".into(),
            "192.168.1.2".into(),
        );
        let old_probe = std::time::Instant::now();
        peer.observe_route("192.168.1.2");
        peer.forget_route_before("192.168.1.2", old_probe);
        assert_eq!(peer.ip, "192.168.1.2");
    }

    // ── PeerRegistry ──

    const PEER: &str = "550e8400-e29b-41d4-a716-446655440000";

    /// Records what the registry reports to the frontend, in order.
    #[derive(Default)]
    struct Recorder(std::sync::Mutex<Vec<String>>);

    impl Recorder {
        fn take(&self) -> Vec<String> {
            std::mem::take(&mut *self.0.lock().unwrap())
        }
    }

    impl PeerEvents for Arc<Recorder> {
        fn discovered(&self, peer: &DiscoveredPeer) {
            let line = format!("discovered {} as {} at {}", peer.id, peer.alias, peer.ip);
            self.0.lock().unwrap().push(line);
        }

        fn lost(&self, id: &str) {
            self.0.lock().unwrap().push(format!("lost {id}"));
        }
    }

    fn recorded_registry() -> (PeerRegistry, Arc<Recorder>) {
        let recorder = Arc::new(Recorder::default());
        (PeerRegistry::new(recorder.clone()), recorder)
    }

    fn identity(alias: &str, caps: &[&str]) -> PeerInfo {
        PeerInfo {
            id: PEER.into(),
            alias: alias.into(),
            device_type: "desktop".into(),
            caps: caps.iter().map(ToString::to_string).collect(),
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_confirmed_peer_is_announced_with_its_identity_and_its_routes_are_merged() {
        let (registry, events) = recorded_registry();
        registry
            .upsert(identity("Studio", &["ack"]), "192.168.1.2")
            .await;
        assert_eq!(
            events.take(),
            [format!("discovered {PEER} as Studio at 192.168.1.2")]
        );

        // The same device over the tailnet, renamed meanwhile: one entry,
        // both routes, the LAN route still preferred.
        registry
            .upsert(identity("Studio PC", &["ack", "chat2"]), "100.100.1.2")
            .await;
        assert_eq!(
            events.take(),
            [format!("discovered {PEER} as Studio PC at 192.168.1.2")]
        );
        let routes = registry
            .read(PEER, |peer| peer.map(DiscoveredPeer::route_ips))
            .await;
        assert_eq!(
            routes,
            Some(vec!["192.168.1.2".to_string(), "100.100.1.2".to_string()])
        );
        assert_eq!(
            registry.known_caps(PEER).await,
            Some(vec!["ack".to_string(), "chat2".to_string()])
        );
        assert_eq!(registry.known_caps("someone-else").await, None);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_bare_handshake_is_recorded_silently_until_the_caller_announces_it() {
        let (registry, events) = recorded_registry();
        let (peer, changed) = registry.observe_handshake(PEER, "192.168.1.2").await;
        assert!(changed, "a new peer is news");
        assert_eq!(peer.alias, "Device-550e8400");
        assert_eq!(peer.known_caps(), None);
        // Seen again at the same address: nothing new. At another: news.
        assert!(!registry.observe_handshake(PEER, "192.168.1.2").await.1);
        assert!(registry.observe_handshake(PEER, "192.168.1.9").await.1);

        let named = registry
            .learn_identity(identity("Studio", &[]))
            .await
            .expect("the peer is known");
        assert_eq!(named.alias, "Studio");
        assert_eq!(named.known_caps(), Some(&[][..]), "1.8.x: known, empty");
        assert_eq!(named.ip, "192.168.1.9");
        assert!(events.take().is_empty(), "nothing was announced so far");

        registry.announce(&named);
        assert_eq!(
            events.take(),
            [format!("discovered {PEER} as Studio at 192.168.1.9")]
        );

        // An identity for a peer that is gone creates nothing.
        registry.clear().await;
        events.take();
        assert!(
            registry
                .learn_identity(identity("Studio", &[]))
                .await
                .is_none()
        );
        assert!(registry.read(PEER, |peer| peer.is_none()).await);
        assert!(events.take().is_empty());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_failed_route_is_forgotten_and_the_last_one_takes_the_peer_with_it() {
        let (registry, events) = recorded_registry();
        registry
            .upsert(identity("Studio", &[]), "192.168.1.2")
            .await;
        registry
            .upsert(identity("Studio", &[]), "100.100.1.2")
            .await;
        events.take();

        registry
            .forget_route(PEER, "192.168.1.2", Instant::now())
            .await;
        assert_eq!(
            events.take(),
            [format!("discovered {PEER} as Studio at 100.100.1.2")]
        );
        registry
            .forget_route(PEER, "100.100.1.2", Instant::now())
            .await;
        assert_eq!(events.take(), [format!("lost {PEER}")]);
        assert!(registry.read(PEER, |peer| peer.is_none()).await);

        // Unknown peer: nothing to forget, nothing to report.
        registry
            .forget_route(PEER, "192.168.1.2", Instant::now())
            .await;
        assert!(events.take().is_empty());

        // A probe that started before the route was seen again does not
        // remove it; the frontend is still told how the peer stands.
        let stale_probe = Instant::now()
            .checked_sub(std::time::Duration::from_secs(1))
            .expect("the monotonic clock is past its first second");
        registry
            .upsert(identity("Studio", &[]), "192.168.1.2")
            .await;
        events.take();
        registry
            .forget_route(PEER, "192.168.1.2", stale_probe)
            .await;
        assert_eq!(
            events.take(),
            [format!("discovered {PEER} as Studio at 192.168.1.2")]
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn an_inbound_sender_is_recorded_unless_the_session_is_refused_first() {
        let (registry, events) = recorded_registry();
        let refused = registry
            .record_inbound(PEER, "192.168.1.66", || {
                Err(AppError::connection("Discovery stopped"))
            })
            .await;
        assert_eq!(refused.unwrap_err().to_string(), "Discovery stopped");
        assert!(registry.read(PEER, |peer| peer.is_none()).await);
        assert!(events.take().is_empty());

        let sender = registry
            .record_inbound(PEER, "192.168.1.66", || Ok(()))
            .await
            .unwrap();
        assert_eq!(sender.alias, "Device-550e8400");
        assert_eq!(
            events.take(),
            [format!(
                "discovered {PEER} as Device-550e8400 at 192.168.1.66"
            )]
        );

        // Past the cap the oldest stranger is dropped, and the frontend
        // hears of that before it hears of the newcomer.
        let stranger = |index: usize| format!("00000000-0000-4000-8000-{index:012}");
        for index in 1..MAX_INBOUND_ONLY_PEERS {
            registry
                .record_inbound(&stranger(index), "192.168.1.66", || Ok(()))
                .await
                .unwrap();
        }
        events.take();
        let newcomer = stranger(MAX_INBOUND_ONLY_PEERS);
        registry
            .record_inbound(&newcomer, "192.168.1.66", || Ok(()))
            .await
            .unwrap();
        assert_eq!(
            events.take(),
            [
                format!("lost {PEER}"),
                format!("discovered {newcomer} as Device-00000000 at 192.168.1.66"),
            ]
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_proven_route_updates_a_known_peer_and_never_creates_one() {
        let (registry, events) = recorded_registry();
        registry.confirm_route(PEER, "192.168.1.2").await;
        assert!(registry.read(PEER, |peer| peer.is_none()).await);
        assert!(events.take().is_empty());

        registry
            .record_inbound(PEER, "192.168.1.66", || Ok(()))
            .await
            .unwrap();
        events.take();
        // The id may arrive in another spelling.
        registry
            .confirm_route(&format!(" {} ", PEER.to_uppercase()), "192.168.1.2")
            .await;
        assert_eq!(
            events.take(),
            [format!(
                "discovered {PEER} as Device-550e8400 at 192.168.1.2"
            )]
        );
        let routes = registry
            .read(PEER, |peer| peer.map(DiscoveredPeer::route_ips))
            .await;
        assert_eq!(routes, Some(vec!["192.168.1.2".to_string()]));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn capabilities_learned_later_are_announced_for_known_peers_only() {
        let (registry, events) = recorded_registry();
        registry.set_caps(PEER, vec!["chat2".into()]).await;
        assert!(events.take().is_empty());
        assert_eq!(registry.known_caps(PEER).await, None);

        registry.observe_handshake(PEER, "192.168.1.2").await;
        assert_eq!(registry.known_caps(PEER).await, None, "not learned yet");
        registry.set_caps(PEER, vec!["chat2".into()]).await;
        assert_eq!(
            events.take(),
            [format!(
                "discovered {PEER} as Device-550e8400 at 192.168.1.2"
            )]
        );
        assert_eq!(
            registry.known_caps(PEER).await,
            Some(vec!["chat2".to_string()])
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn the_route_monitor_is_given_every_route_and_stopping_loses_every_peer() {
        let (registry, events) = recorded_registry();
        registry
            .upsert(identity("Studio", &[]), "192.168.1.2")
            .await;
        registry
            .upsert(identity("Studio", &[]), "100.100.1.2")
            .await;
        registry
            .record_inbound(PEER, "192.168.1.66", || Ok(()))
            .await
            .unwrap();
        let other = "00000000-0000-4000-8000-000000000001";
        registry.observe_handshake(other, "192.168.1.7").await;
        events.take();

        let mut routes = registry.monitored_routes().await;
        routes.sort();
        let route = |id: &str, ip: &str| (id.to_string(), ip.to_string());
        assert_eq!(
            routes,
            [
                route(other, "192.168.1.7"),
                route(PEER, "100.100.1.2"),
                route(PEER, "192.168.1.2"),
                route(PEER, "192.168.1.66"),
            ]
        );

        registry.clear().await;
        let mut lost = events.take();
        lost.sort();
        assert_eq!(lost, [format!("lost {other}"), format!("lost {PEER}")]);
        assert!(registry.monitored_routes().await.is_empty());
    }
}
