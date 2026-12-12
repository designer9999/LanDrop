# Using LanDrop over Tailscale

LanDrop can reach a device on another network when both devices are connected to the
same Tailscale network (tailnet). It uses the Tailscale client that is already
installed and connected: there is no LanDrop account, server, setup code or token,
and LanDrop never changes Tailscale's configuration. Sharing on the local network is
unaffected.

Windows, macOS and Linux desktops find each other automatically. Android phones are
supported since 2.0.1; a phone is found by a desktop first and remembers it from then
on. How this works on each platform is described in the
[Tailscale discovery architecture](../architecture/tailscale-discovery.md).

## Requirements

- LanDrop running on both devices. A device that only runs Tailscale is not a
  contact.
- Tailscale connected on both devices, in the same tailnet.
- The tailnet's access policy and each device's firewall allow TCP port `29171`
  between the two devices.
- A Tailscale IPv4 address on each device. IPv6-only tailnet addresses are not used.

The devices do not need to be in the same country or on the same Wi-Fi. Both must be
online at the same time: LanDrop does not store messages for a device that is away.

On macOS and Linux, LanDrop reads the peer list with `tailscale status --json`, so the
`tailscale` command-line tool must be installed with the desktop client. On Windows,
LanDrop does not call Tailscale at all; it reads the routes Tailscale has added to
Windows.

## Setting up

1. Connect Tailscale on both devices as you normally do.
2. Open LanDrop on both. **Settings → Tailscale** shows whether LanDrop sees the
   Tailscale connection.
3. On each Windows PC, press **Allow** under **Settings → Tailscale** once (see
   [Windows Firewall](#windows-firewall)).
4. Wait for the other device to appear, or press **Rescan**. A device whose app was
   opened after Tailscale was already connected can take up to about two minutes to
   appear without Rescan.
5. Select the device and send text, files or folders as usual.

### Phones

The Tailscale app on Android does not tell other apps which devices are in the
tailnet, so a phone cannot look for a device it has never heard from.

1. Connect Tailscale on the phone and open LanDrop.
2. Open LanDrop on a desktop in the same tailnet. The desktop finds the phone, and
   the phone then shows the desktop.
3. From then on the phone remembers that desktop (up to 32 devices, each for 90 days
   after it was last seen) and finds it again after either app restarts.

Two phones cannot find each other over Tailscale. On mobile data, connections that do
not come through the Tailscale tunnel are refused, even when the carrier uses the same
address range as Tailscale.

## Windows Firewall

Windows often classifies the Tailscale adapter as a public network, where the
standard first-run firewall prompt does not allow incoming connections. The other
device then sees nothing arrive.

**Settings → Tailscale → Allow** asks for administrator permission once and adds two
inbound rules that apply to LanDrop's program only, on every network profile:

- TCP `29171` from the local subnet and from the Tailscale range `100.64.0.0/10`;
- UDP `5353` (mDNS discovery) from the local subnet.

The setting shows "Firewall allows LanDrop" when both rules exist. Do this on each
Windows PC. LanDrop does not open a port to the internet, and you should not enable
Tailscale Funnel or forward a router port for it.

## What appears in the app

- Only a device that answers as LanDrop becomes a contact. Other machines in the
  tailnet, including Mullvad exit nodes, never appear.
- One device has one entry even when it is reachable both on the LAN and over
  Tailscale. An icon on the conversation shows which route is in use. LAN is
  preferred whenever it works; if the LAN address stops responding, the next send
  uses Tailscale.
- A device that closes LanDrop or disconnects leaves the live list within a short
  time. Its conversation moves under **Earlier** and stays readable and searchable.
  Sending to it is disabled until it is back; a draft you had started is kept.

## Troubleshooting

The message under **Settings → Tailscale** says what LanDrop currently sees.

| Symptom or message | What to check |
| --- | --- |
| "Tailscale is disconnected or its Windows adapter is unavailable" | Connect Tailscale normally. LanDrop does not start or configure it. |
| "Tailscale exposes aggregated routes" or "needs Tailscale IPv4 peer routes" (Windows) | The tailnet gives Windows a single route for all peers, or no IPv4 address. LanDrop will not scan the whole range, so automatic discovery is unavailable in this configuration. |
| "Tailscale CLI not found" (macOS, Linux) | Install the desktop Tailscale client including its `tailscale` command. On macOS, LanDrop also looks in the app bundle and the Homebrew locations. |
| "Tailscale is not connected" | Connect the existing client, then press **Rescan**. |
| "Tailscale is not connected on this device" (Android) | Turn Tailscale on in its app. LanDrop looks for the active VPN tunnel. |
| Tailscale is connected but the other device does not appear | Confirm the other device runs LanDrop, not only Tailscale. On each Windows PC use **Settings → Tailscale → Allow**. Check that the tailnet policy allows TCP `29171` in both directions. Press **Rescan**. |
| A phone does not show a desktop | Open LanDrop on the desktop while the phone's app is open, so the desktop can make the first contact. |
| Two computers on the same LAN do not find each other | Check Wi-Fi client isolation, multicast filtering and the host firewall, and that both addresses share their first three numbers (LanDrop treats the LAN as a `/24`). |
| A remote transfer is slow | Check both uplinks and `tailscale ping` to the other device; a relayed Tailscale path is slower than a direct one. |
| A transfer fails part-way | Check disk space and connectivity, then use **Retry** on the message. The transfer starts again from the beginning; there is no resume. |
| An old conversation has no live device | Expected. History is kept independently of who is online. |

When Tailscale or the internet connection itself misbehaves on Windows, the
[network diagnostics capture](network-diagnostics.md) records what the system saw
without touching Tailscale.

Follow your existing tailnet policy. For a new policy Tailscale recommends
[grants](https://tailscale.com/docs/features/access-control/grants). Its
[CLI reference](https://tailscale.com/docs/reference/tailscale-cli) covers status and
ping, and [connection types](https://tailscale.com/docs/reference/connection-types)
explains direct and relayed paths.

## Limits and trust

- Tailscale protects its own tunnel. The new LanDrop protocol also encrypts
  messages and files between the apps on either route. Both endpoints must
  support it. Versions through 2.2.0 send plaintext on LAN.
- The first encrypted exchange remembers the other device's key automatically.
  Start on a trusted network and keep your tailnet policy narrow. A changed
  key stops transfers. See [SECURITY.md](../../SECURITY.md).
- The second check mark means the receiver acknowledged delivery. Interrupted
  transfers must be retried from the start. See the
  [protocol reference](../architecture/protocol.md).
- LanDrop has no relay of its own. Tailscale may relay its encrypted tunnel when a
  direct path is not possible; the "Tailscale" route in LanDrop does not say which.
- On Windows, discovery depends on Tailscale installing one route per peer. Tailnets
  configured for a single aggregated route are not supported, and machines with
  administrator-modified routing for the Tailscale range have not been qualified.
- Headscale is expected to work through the standard Tailscale client but has not
  been tested in a live Headscale environment.

## Two-device acceptance check

These steps exercise the real clients and network policy. Automated protocol tests on
one machine cannot stand in for them.

1. Open LanDrop on two desktops that share a LAN and a tailnet. Wait for discovery and
   confirm there is one entry for the other device, on the LAN route.
2. Send a short message and a file in each direction. Compare the received file's
   SHA-256 with the original using an external checksum tool.
3. Move one desktop to a different network, keeping Tailscale connected. Confirm the
   other device is reachable over Tailscale and repeat the messages and files in both
   directions.
4. Return to the shared LAN. Confirm there is still one entry and that LAN is used
   again.
5. Start a draft, then quit LanDrop on the other device. Confirm the device leaves the
   live list, the draft is still there and Send is disabled.
6. Restart LanDrop while the other device's app is still closed. Confirm the device
   does not come back as online and its conversation is listed under **Earlier** with
   its messages.
7. With a phone: connect Tailscale on the phone on mobile data, open LanDrop on phone
   and desktop, and confirm each shows the other and that a message and a file arrive
   in both directions. Close and reopen the phone app and confirm it finds the desktop
   again.
