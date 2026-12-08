//! Bounded app-presence probes over the installed Tailscale connection.
//! Windows inventories OS routes through notifications, never CLI or LocalAPI.

use std::collections::HashSet;
use std::net::Ipv4Addr;

#[cfg(any(
    not(any(target_os = "windows", target_os = "android", target_os = "ios")),
    test
))]
mod cli;
mod discover;
/// Mobile Tailscale apps expose no peer list to other apps. Android discovery
/// therefore works from devices that have contacted this one over the tunnel and
/// from devices remembered from earlier sessions; every candidate must still pass
/// the LanDrop identity probe before it becomes visible.
#[cfg(any(target_os = "android", target_os = "ios", test))]
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
pub(crate) mod mobile;
mod schedule;
#[cfg(target_os = "windows")]
pub(crate) mod windows;

#[cfg(not(any(target_os = "windows", target_os = "android", target_os = "ios")))]
use cli::online_peers;
pub(super) use discover::run_tailnet_discovery;
use schedule::{DISCOVERY_COOLDOWN, PROBE_CONCURRENCY, ProbeSchedule};

pub(crate) fn is_tailscale_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 100 && (64..=127).contains(&b)
}

/// Own the inventory worker for this discovery lifetime. Windows deliberately
/// has no `online_peers` CLI entry point to accidentally call.
pub(crate) async fn run_inventory(
    cancel: tokio_util::sync::CancellationToken,
    tx: tokio::sync::watch::Sender<Result<HashSet<Ipv4Addr>, String>>,
) {
    #[cfg(target_os = "windows")]
    windows::run(cancel, tx).await;

    #[cfg(not(target_os = "windows"))]
    loop {
        let result = tokio::select! {
            _ = cancel.cancelled() => return,
            result = online_peers() => result,
        };
        if tx.send(result).is_err() {
            return;
        }
        #[cfg(any(target_os = "android", target_os = "ios"))]
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = mobile::wakeup().notified() => {}
            _ = tokio::time::sleep(DISCOVERY_COOLDOWN) => {}
        }
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = tokio::time::sleep(DISCOVERY_COOLDOWN) => {}
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub(crate) async fn online_peers() -> Result<HashSet<Ipv4Addr>, String> {
    if local_tunnel_ipv4().is_none() {
        return Err("Tailscale is not connected on this device".into());
    }
    Ok(mobile::candidates())
}

#[cfg(any(not(target_os = "windows"), test))]
/// Interface names Tailscale gives its tunnel: `tun*` (Android VpnService),
/// `tailscale*` (Linux), `utun*` (macOS). Cellular and Wi-Fi interfaces can also
/// carry carrier-grade 100.64.0.0/10 addresses, so the name matters.
fn is_tunnel_interface(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("tun") || name.starts_with("tailscale") || name.starts_with("utun")
}

/// This device's Tailscale IPv4 address, if its tunnel interface is up.
#[cfg(not(target_os = "windows"))]
pub(crate) fn local_tunnel_ipv4() -> Option<Ipv4Addr> {
    tunnel_ipv4_from(local_ip_address::list_afinet_netifas().unwrap_or_default())
}

#[cfg(any(not(target_os = "windows"), test))]
fn tunnel_ipv4_from(interfaces: Vec<(String, std::net::IpAddr)>) -> Option<Ipv4Addr> {
    interfaces.into_iter().find_map(|(name, ip)| match ip {
        std::net::IpAddr::V4(ip) if is_tailscale_ipv4(ip) && is_tunnel_interface(&name) => Some(ip),
        _ => None,
    })
}

/// A connection that reached this device's own Tailscale tunnel address from a
/// tailnet address came through Tailscale, which only delivers packets from
/// authenticated tailnet nodes allowed by the tailnet policy. A carrier-CGNAT
/// neighbour cannot reach the tunnel address.
#[cfg(any(not(target_os = "windows"), test))]
pub(crate) fn arrived_over_tunnel(
    local: Ipv4Addr,
    remote: Ipv4Addr,
    tunnel: Option<Ipv4Addr>,
) -> bool {
    tunnel == Some(local) && is_tailscale_ipv4(remote) && remote != local
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tunnel_address_requires_a_tunnel_interface() {
        let carrier = (
            "rmnet_data1".to_string(),
            std::net::IpAddr::V4(Ipv4Addr::new(100, 72, 1, 9)),
        );
        let wifi = (
            "wlan0".to_string(),
            std::net::IpAddr::V4(Ipv4Addr::new(192, 168, 0, 20)),
        );
        let tunnel = (
            "tun0".to_string(),
            std::net::IpAddr::V4(Ipv4Addr::new(100, 104, 195, 26)),
        );
        assert_eq!(tunnel_ipv4_from(vec![carrier.clone(), wifi.clone()]), None);
        assert_eq!(
            tunnel_ipv4_from(vec![carrier, wifi, tunnel]),
            Some(Ipv4Addr::new(100, 104, 195, 26))
        );
        assert!(is_tunnel_interface("tailscale0") && is_tunnel_interface("utun4"));
    }

    #[test]
    fn only_connections_to_our_tunnel_address_count_as_tailnet() {
        let phone = Ipv4Addr::new(100, 104, 195, 26);
        let tunnel = Some(phone);
        let pc = Ipv4Addr::new(100, 119, 196, 75);
        assert!(arrived_over_tunnel(phone, pc, tunnel));
        // Carrier CGNAT address on the cellular interface, not the tunnel.
        assert!(!arrived_over_tunnel(
            Ipv4Addr::new(100, 72, 1, 9),
            pc,
            tunnel
        ));
        assert!(!arrived_over_tunnel(
            phone,
            Ipv4Addr::new(192, 168, 0, 5),
            tunnel
        ));
        assert!(!arrived_over_tunnel(phone, pc, None));
    }

    #[test]
    fn does_not_treat_all_100_addresses_as_tailscale() {
        assert!(!is_tailscale_ipv4(Ipv4Addr::new(100, 63, 255, 255)));
        assert!(is_tailscale_ipv4(Ipv4Addr::new(100, 64, 0, 1)));
        assert!(is_tailscale_ipv4(Ipv4Addr::new(100, 127, 255, 254)));
        assert!(!is_tailscale_ipv4(Ipv4Addr::new(100, 128, 0, 1)));
    }
}
