//! Discovery: finding peers and keeping track of the routes to them.
//!
//! One discovery run (`run_discovery`) drives five tasks until it is
//! cancelled: mDNS (`mdns`), the TCP acceptor (`session::inbound`), the
//! periodic LAN scan (`lan_scan`), tailnet discovery (`tailnet`) and the
//! route monitor (`route_monitor`). They share the peer registry
//! (`registry`); `resolve` finds a route for a send.

mod lan_scan;
mod mdns;
pub(crate) mod netif;
pub(crate) mod registry;
pub(crate) mod resolve;
mod route_monitor;
mod sweep;
pub(crate) mod tailnet;

use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::sync::Arc;
use tauri::AppHandle;
use tokio::sync::{Mutex, Notify};
use tokio_util::sync::CancellationToken;

use lan_scan::run_lan_scan;
use mdns::{MdnsContext, run_mdns};
use netif::get_local_ipv4;
use registry::PeerRegistry;
use route_monitor::monitor_routes;
use tailnet::run_tailnet_discovery;

use crate::events::{self, LogLevel};
use crate::identity::DeviceIdentity;
use crate::session::inbound::{InboundGate, SessionContext, accept_sessions};
use crate::settings::ReceiveSettingsStore;

/// Run discovery: announce and browse over mDNS, accept TCP sessions on the
/// listener `LanService::start` bound, heal by LAN scan, track tailnet peers.
pub(crate) async fn run_discovery(
    handle: AppHandle,
    cancel: CancellationToken,
    identity: DeviceIdentity,
    registry: PeerRegistry,
    settings: ReceiveSettingsStore,
    alias_rx: tokio::sync::watch::Receiver<String>,
    inbound: InboundGate,
) {
    // Get our local LAN IP
    let local_ip = get_local_ipv4().unwrap_or(Ipv4Addr::UNSPECIFIED);
    events::lan_log(&handle, LogLevel::Info, &format!("Local IP: {}", local_ip));

    let my_id = identity.id.to_string();
    let tailnet_ips = Arc::new(Mutex::new(HashSet::new()));
    let (tailnet_hints, tailnet_hint_rx) = tokio::sync::mpsc::channel(64);
    let rescan = Arc::new(Notify::new());

    // ── Task 1: mDNS — register this device, browse for others ──
    let mdns_processor = tokio::spawn(run_mdns(
        MdnsContext {
            handle: handle.clone(),
            cancel: cancel.clone(),
            registry: registry.clone(),
            my_id: my_id.clone(),
            my_uuid: identity.id_bytes(),
            device_type: identity.device_type.clone(),
            alias_rx: alias_rx.clone(),
            rescan: rescan.clone(),
        },
        local_ip,
    ));

    // ── Task 2: TCP listener — accepts incoming transfers ──
    let tcp_acceptor = tokio::spawn(accept_sessions(
        inbound,
        SessionContext {
            handle: handle.clone(),
            settings,
            registry: registry.clone(),
            #[cfg(not(target_os = "windows"))]
            tailnet_ips: tailnet_ips.clone(),
            tailnet_hints,
            alias_rx: alias_rx.clone(),
            device_type: identity.device_type.clone(),
            my_uuid: identity.id_bytes(),
            cancel: cancel.clone(),
        },
    ));

    // ── Task 3: same-LAN TCP healer scan ──
    let lan_scanner = tokio::spawn(run_lan_scan(
        handle.clone(),
        cancel.clone(),
        registry.clone(),
        my_id.clone(),
        identity.id_bytes(),
        rescan,
    ));

    let tailnet_scanner = tokio::spawn(run_tailnet_discovery(
        handle.clone(),
        cancel.clone(),
        identity.id_bytes(),
        my_id.clone(),
        registry.tailnet_loop_map(),
        tailnet_ips,
        tailnet_hint_rx,
    ));
    let route_monitor = tokio::spawn(monitor_routes(
        cancel.clone(),
        identity.id_bytes(),
        registry,
    ));
    let (mdns, ..) = tokio::join!(
        mdns_processor,
        tcp_acceptor,
        lan_scanner,
        tailnet_scanner,
        route_monitor
    );

    // Graceful shutdown — send mDNS goodbye
    if let Ok(Some(mdns)) = mdns {
        crate::logging::debug_on_err(mdns.shutdown(), "shut down the mDNS daemon");
    }
}
