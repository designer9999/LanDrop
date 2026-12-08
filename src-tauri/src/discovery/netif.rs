//! This device's place on the LAN: which of its addresses to announce and
//! which peer addresses share its network.

use std::net::{IpAddr, Ipv4Addr};

use super::tailnet;

const BAD_INTERFACE_KEYWORDS: &[&str] = &[
    "tailscale",
    "tun",
    "tap",
    "wg",
    "vpn",
    "proton",
    "nord",
    "mullvad",
    "wireguard",
    "virtual",
    "hyper-v",
    "vethernet",
    "vmware",
    "virtualbox",
    "wsl",
    "docker",
    "bluetooth",
    "loopback",
];

fn is_bad_interface(name: &str) -> bool {
    let name_lower = name.to_lowercase();
    BAD_INTERFACE_KEYWORDS
        .iter()
        .any(|keyword| name_lower.contains(keyword))
}

fn is_usable_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    !(tailnet::is_tailscale_ipv4(ip)
        || ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || octets[0] == 169 && octets[1] == 254)
}

fn private_ipv4_score(ip: Ipv4Addr) -> i32 {
    let octets = ip.octets();
    if octets[0] == 192 && octets[1] == 168 {
        30
    } else if octets[0] == 172 && (16..=31).contains(&octets[1]) {
        20
    } else if octets[0] == 10 {
        10
    } else {
        1
    }
}

fn is_same_lan_ipv4(local_ip: Ipv4Addr, peer_ip: Ipv4Addr) -> bool {
    let local = local_ip.octets();
    let peer = peer_ip.octets();
    local[0] == peer[0] && local[1] == peer[1] && local[2] == peer[2]
}

fn local_interface_score(name: &str, ip: Ipv4Addr) -> i32 {
    if !is_usable_ipv4(ip) {
        return -1000;
    }

    let mut score = private_ipv4_score(ip);
    if is_bad_interface(name) {
        score -= 100;
    }
    score
}

pub(super) fn peer_address_score(local_ip: Ipv4Addr, peer_ip: Ipv4Addr) -> i32 {
    if !is_usable_ipv4(peer_ip) || !is_same_lan_ipv4(local_ip, peer_ip) {
        return -1000;
    }

    let mut score = private_ipv4_score(peer_ip);
    score += 100;

    score
}

/// Get the local LAN IPv4 address, preferring physical private LAN adapters over VPN/VM adapters.
pub(crate) fn get_local_ipv4() -> Option<Ipv4Addr> {
    let interfaces = local_ip_address::list_afinet_netifas().unwrap_or_default();

    interfaces
        .iter()
        .filter_map(|(name, ip)| match ip {
            IpAddr::V4(v4) => Some((*v4, local_interface_score(name, *v4))),
            _ => None,
        })
        .filter(|(_, score)| *score > 0)
        .max_by_key(|(_, score)| *score)
        .map(|(ip, _)| ip)
        .or_else(|| {
            interfaces.iter().find_map(|(name, ip)| {
                if is_bad_interface(name) {
                    return None;
                }
                match ip {
                    IpAddr::V4(v4) if is_usable_ipv4(*v4) => Some(*v4),
                    _ => None,
                }
            })
        })
        .or_else(|| {
            interfaces.iter().find_map(|(_, ip)| match ip {
                IpAddr::V4(v4) if is_usable_ipv4(*v4) => Some(*v4),
                _ => None,
            })
        })
}

pub(crate) fn is_current_lan_peer_ip(peer_ip: &str) -> bool {
    match (get_local_ipv4(), peer_ip.parse::<Ipv4Addr>()) {
        (Some(local_ip), Ok(peer_ip)) => is_same_lan_ipv4(local_ip, peer_ip),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tailnet_address_is_not_a_lan_scan_interface() {
        assert!(!is_usable_ipv4(Ipv4Addr::new(100, 100, 1, 2)));
        assert!(is_bad_interface("Tailscale"));
        assert!(is_bad_interface("tailscale0"));
    }

    #[test]
    fn scores_private_ranges_in_preference_order() {
        // 192.168/16 beats 172.16-31 beats 10/8 beats anything public.
        assert!(
            private_ipv4_score(Ipv4Addr::new(192, 168, 1, 5))
                > private_ipv4_score(Ipv4Addr::new(172, 20, 1, 5))
        );
        assert!(
            private_ipv4_score(Ipv4Addr::new(172, 20, 1, 5))
                > private_ipv4_score(Ipv4Addr::new(10, 0, 0, 5))
        );
        assert!(
            private_ipv4_score(Ipv4Addr::new(10, 0, 0, 5))
                > private_ipv4_score(Ipv4Addr::new(8, 8, 8, 8))
        );
        // 172.15 and 172.32 are outside the private block.
        assert_eq!(private_ipv4_score(Ipv4Addr::new(172, 15, 0, 1)), 1);
        assert_eq!(private_ipv4_score(Ipv4Addr::new(172, 32, 0, 1)), 1);
        assert_eq!(private_ipv4_score(Ipv4Addr::new(172, 16, 0, 1)), 20);
        assert_eq!(private_ipv4_score(Ipv4Addr::new(172, 31, 0, 1)), 20);
    }

    #[test]
    fn rejects_unusable_ipv4_addresses() {
        assert!(is_usable_ipv4(Ipv4Addr::new(192, 168, 0, 2)));
        assert!(!is_usable_ipv4(Ipv4Addr::LOCALHOST));
        assert!(!is_usable_ipv4(Ipv4Addr::UNSPECIFIED));
        assert!(!is_usable_ipv4(Ipv4Addr::new(224, 0, 0, 251)));
        // Link-local autoconfiguration
        assert!(!is_usable_ipv4(Ipv4Addr::new(169, 254, 1, 1)));
    }

    #[test]
    fn penalizes_virtual_and_vpn_interfaces() {
        assert!(is_bad_interface("wg0"));
        assert!(is_bad_interface("vEthernet (WSL)"));
        assert!(is_bad_interface("Hyper-V Virtual Adapter"));
        assert!(!is_bad_interface("Wi-Fi"));
        assert!(!is_bad_interface("eth0"));

        let ip = Ipv4Addr::new(192, 168, 1, 10);
        assert!(local_interface_score("Wi-Fi", ip) > local_interface_score("wg0", ip));
        // Unusable addresses are ruled out entirely, whatever the interface.
        assert_eq!(local_interface_score("Wi-Fi", Ipv4Addr::LOCALHOST), -1000);
    }

    #[test]
    fn scores_peers_only_on_the_local_lan() {
        let local = Ipv4Addr::new(192, 168, 1, 10);
        assert!(is_same_lan_ipv4(local, Ipv4Addr::new(192, 168, 1, 44)));
        assert!(!is_same_lan_ipv4(local, Ipv4Addr::new(192, 168, 2, 44)));

        assert!(peer_address_score(local, Ipv4Addr::new(192, 168, 1, 44)) > 0);
        assert_eq!(
            peer_address_score(local, Ipv4Addr::new(10, 0, 0, 44)),
            -1000
        );
        assert_eq!(peer_address_score(local, Ipv4Addr::LOCALHOST), -1000);
    }
}
