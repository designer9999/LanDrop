//! The tailnet inventory on desktop systems other than Windows: the peers the
//! local `tailscale` CLI reports as online.

#[cfg(any(
    not(any(target_os = "windows", target_os = "android", target_os = "ios")),
    test
))]
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;

use super::is_tailscale_ipv4;

// `tailscale status --json`, read only where the CLI inventory below runs:
// desktop systems other than Windows. Phones have no CLI.
#[cfg(any(
    not(any(target_os = "windows", target_os = "android", target_os = "ios")),
    test
))]
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Status {
    backend_state: String,
    #[serde(default)]
    peer: Option<HashMap<String, Peer>>,
}

#[cfg(any(
    not(any(target_os = "windows", target_os = "android", target_os = "ios")),
    test
))]
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Peer {
    #[serde(default)]
    online: bool,
    #[serde(default, rename = "TailscaleIPs")]
    tailscale_ips: Vec<String>,
    #[serde(default, rename = "DNSName")]
    dns_name: String,
    #[serde(default)]
    exit_node_option: bool,
    #[serde(default)]
    location: Option<serde_json::Value>,
}

#[cfg(any(
    not(any(target_os = "windows", target_os = "android", target_os = "ios")),
    test
))]
impl Peer {
    fn is_service_node(&self) -> bool {
        let dns = self.dns_name.trim_end_matches('.').to_ascii_lowercase();
        dns == "mullvad.ts.net"
            || dns.ends_with(".mullvad.ts.net")
            || (self.exit_node_option && self.location.is_some())
    }
}

#[cfg(any(
    not(any(target_os = "windows", target_os = "android", target_os = "ios")),
    test
))]
pub(crate) fn parse_status(bytes: &[u8]) -> Result<HashSet<Ipv4Addr>, String> {
    let status: Status = serde_json::from_slice(bytes)
        .map_err(|_| "Tailscale returned an unsupported status response".to_string())?;
    if status.backend_state != "Running" {
        return Err("Tailscale is not connected; connect the desktop Tailscale client".into());
    }
    Ok(status
        .peer
        .unwrap_or_default()
        .values()
        .filter(|peer| peer.online && !peer.is_service_node())
        .flat_map(|peer| &peer.tailscale_ips)
        .filter_map(|ip| ip.parse::<Ipv4Addr>().ok())
        .filter(|ip| is_tailscale_ipv4(*ip))
        .collect())
}

#[cfg(not(any(target_os = "windows", target_os = "android", target_os = "ios")))]
pub(crate) async fn online_peers() -> Result<HashSet<Ipv4Addr>, String> {
    use std::path::PathBuf;
    use std::process::Stdio;
    use std::time::Duration;
    use tokio::io::AsyncReadExt;

    #[allow(unused_mut)]
    let mut candidates = vec![PathBuf::from("tailscale")];
    #[cfg(target_os = "macos")]
    candidates.extend([
        PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale"),
        PathBuf::from("/usr/local/bin/tailscale"),
        PathBuf::from("/opt/homebrew/bin/tailscale"),
    ]);

    for executable in candidates {
        let mut command = tokio::process::Command::new(executable);
        command
            .args(["status", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err("Cannot run the local Tailscale client".into()),
        };
        let Some(stdout) = child.stdout.take() else {
            return Err("Cannot read Tailscale status".into());
        };
        const MAX_STATUS_BYTES: u64 = 8 * 1024 * 1024;
        let result = tokio::time::timeout(Duration::from_secs(5), async {
            let mut output = Vec::new();
            stdout
                .take(MAX_STATUS_BYTES + 1)
                .read_to_end(&mut output)
                .await
                .map_err(|_| "Cannot read Tailscale status".to_string())?;
            if output.len() as u64 > MAX_STATUS_BYTES {
                return Err("Tailscale status exceeded the size limit".to_string());
            }
            if !child
                .wait()
                .await
                .map_err(|_| "Cannot wait for Tailscale status".to_string())?
                .success()
            {
                return Err(
                    "Tailscale is unavailable; check that its desktop client is connected"
                        .to_string(),
                );
            }
            parse_status(&output)
        })
        .await;
        return result
            .unwrap_or_else(|_| Err("The local Tailscale status command timed out".into()));
    }
    Err(
        "Tailscale CLI not found; install the desktop Tailscale client to discover tailnet devices"
            .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_service_nodes_but_keeps_colleague_exit_nodes() {
        let parsed = parse_status(br#"{"BackendState":"Running","Peer":{
            "mullvad":{"Online":true,"DNSName":"se-sto.MULLVAD.ts.net.","TailscaleIPs":["100.64.0.1"]},
            "location":{"Online":true,"ExitNodeOption":true,"Location":{"Country":"SE"},"TailscaleIPs":["100.64.0.2"]},
            "colleague":{"Online":true,"ExitNodeOption":true,"Location":null,"DNSName":"pc.tailnet.ts.net.","TailscaleIPs":["100.64.0.3"]},
            "suffix_boundary":{"Online":true,"DNSName":"notmullvad.ts.net.","TailscaleIPs":["100.64.0.4"]},
            "spoofed_suffix":{"Online":true,"DNSName":"mullvad.ts.net.example.org.","TailscaleIPs":["100.64.0.5"]}
        }}"#).unwrap();
        assert_eq!(
            parsed,
            [3, 4, 5].map(|n| Ipv4Addr::new(100, 64, 0, n)).into()
        );
    }

    #[test]
    fn uses_only_online_tailnet_ipv4_addresses() {
        let parsed = parse_status(
            br#"{"BackendState":"Running","Peer":{
            "a":{"Online":true,"TailscaleIPs":["100.100.1.2","fd7a:115c:a1e0::1","8.8.8.8"]},
            "b":{"Online":false,"TailscaleIPs":["100.100.1.3"]},
            "c":{"Online":true,"TailscaleIPs":["100.100.1.2"]}}}"#,
        )
        .unwrap();
        assert_eq!(parsed, HashSet::from([Ipv4Addr::new(100, 100, 1, 2)]));
    }

    #[test]
    fn rejects_disconnected_or_invalid_status() {
        assert!(parse_status(br#"{"BackendState":"Stopped"}"#).is_err());
        assert!(parse_status(br#"{"BackendState":"NeedsLogin"}"#).is_err());
        assert!(parse_status(br#"{"BackendState":"NoState"}"#).is_err());
        assert!(parse_status(b"invalid").is_err());
        assert!(
            parse_status(br#"{"BackendState":"Running"}"#)
                .unwrap()
                .is_empty()
        );
    }
}
