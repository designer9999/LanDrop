# Tailscale discovery

LanDrop can reach devices on other networks through a tailnet the user already has.
It adds no server, account, setup code or token, and it never starts, configures or
signs in to Tailscale. This document describes how devices are found over Tailscale
on each platform as the code works now. For the user-facing steps and
troubleshooting see the [Tailscale guide](../guides/tailscale.md); for the handshake
and frames used by the probes see [`protocol.md`](protocol.md).

## Model

- A **Tailscale address** is an IPv4 address in `100.64.0.0/10`. IPv6 tailnet
  addresses are not used.
- Each platform has an **inventory**: a set of Tailscale addresses that might run
  LanDrop. How it is built differs per platform and is described below.
- An inventory entry is only a **candidate**. It becomes a visible device after an
  identity probe: TCP `29171`, UUID handshake, `discover`, and an `identity` answer
  whose `app` is `"LanDrop"`. Other tailnet machines never appear as contacts.
- A device is one entry per UUID with at most one LAN and one Tailscale address. LAN is
  preferred whenever it is known; Tailscale is used when it is the only route or when
  the LAN address fails during connection establishment.
- The current state is published as `tailscale_status` with `state` `available`,
  `unavailable` or `stopped` and a readable `message`, shown under
  **Settings → Tailscale**.

Discovery is a routing hint. Tailscale controls who reaches the tunnel.
LanDrop applies the same [TLS 1.3 handshake and device key checks](protocol.md#handshake)
on LAN and Tailscale. A fallback never bypasses those checks.

## Inventory by platform

### Windows: route table, no Tailscale API

On Windows LanDrop does not run the Tailscale CLI and does not connect to its
LocalAPI. It reads what Tailscale has already installed in the operating system.

- **Adapter.** The Tailscale tunnel adapter is recognised by its fixed interface
  GUID, `{37217669-42DA-4657-A55B-0D995D328250}`, and must be up. Two matching
  adapters are treated as ambiguous and discovery reports unavailable. The adapter's
  own `100.64.0.0/10` addresses are the local Tailscale addresses; without one,
  discovery reports that IPv4 peer routes are needed.
- **Candidates.** Every exact `/32` route to a `100.64.0.0/10` address on that
  adapter, except the local addresses and `100.100.100.100` (Tailscale's local DNS
  and service address, "Quad100"). A route in that range with a prefix of `/10` or
  shorter means Tailscale has aggregated its peers; LanDrop then reports discovery
  unavailable instead of scanning the range. Other prefixes are ignored. More than
  10,000 candidates is also reported as unavailable.
- **Change notifications.** LanDrop subscribes to Windows route-change notifications
  before taking its first snapshot. A notification is treated as "something changed":
  the current inventory is invalidated at once and the whole table is re-read 300 ms
  later, so a burst of events costs one read. Once a snapshot exists, only events for
  `100.64.0.0/10` IPv4 routes, on any adapter, count. Without any event the table is
  re-read every 5 minutes, and a snapshot older than that plus 5 seconds stops
  authorising connections even if the re-read stalls.
- **Generations.** Every invalidation increments a generation counter. A route binding
  is the tuple of local Tailscale address, adapter index and generation; anything
  started under one binding is abandoned if the binding is no longer current.
- **Read-only.** The adapter list and route table are read through the `netdev`
  (default features disabled) and `net-route` crates; no route is ever added, changed
  or removed. The watcher is owned by the discovery run and is unregistered when
  discovery stops, which also clears the inventory.

**Service nodes.** A tailnet with Mullvad exit nodes has hundreds of routes that will
never run LanDrop. Each candidate is classified with one reverse-DNS (PTR) query sent
from the local Tailscale address to `100.100.100.100:53` over UDP: at most 8 in
flight, 1 second each, recursion not requested, and no fallback to the system
resolver, a public resolver or TCP. A name ending in `.mullvad.ts.net` marks a service
node. A classification is kept for 10 minutes and then checked again; a failed lookup
is retried after 60 seconds, doubling to at most 5 minutes. The result only schedules
work: it grants no trust, and a DNS failure never hides a device permanently.

- Addresses classified as service nodes are neither probed nor accepted.
- Addresses classified as ordinary nodes are probed.
- Addresses whose lookup failed are treated as ordinary but share a budget of four
  probes per 30 seconds, so a DNS outage cannot turn into a scan of every route.
- Incoming connections are accepted from any candidate not yet classified as a
  service node, so two devices starting at the same moment can answer each other's
  first probe before DNS has finished.

### macOS and Linux: `tailscale status --json`

Every 30 seconds LanDrop runs the installed client's `tailscale status --json` and
reads the result; it issues no other command. The binary is looked up on `PATH` and,
on macOS, also in the app bundle and the two Homebrew locations. The call is limited
to 5 seconds and 8 MiB of output.

The inventory is the Tailscale IPv4 addresses of peers reported online, when the
client's backend state is `Running`. Peers whose DNS name is under `mullvad.ts.net`,
or that are exit-node options with a location, are left out. If the CLI is missing,
fails, times out or returns something unreadable, discovery reports unavailable with
the reason.

### Android: devices that contacted this phone

The Tailscale app on a phone gives other apps no list of peers, so a phone cannot
look for devices it has never heard from. Its inventory is the set of **remembered
addresses**:

- Tailscale is considered connected when an interface named `tun*` holds a
  `100.64.0.0/10` address. Without it, discovery reports that Tailscale is not
  connected on this device. The interface name matters because mobile carriers also
  hand out `100.64.0.0/10` addresses on the cellular interface.
- An address is remembered when a connection from it reaches LanDrop's port on the
  phone's own tunnel address, or when an identity probe to it succeeds. Up to 32
  addresses are kept, each for 90 days after it was last seen, in the app's private
  data directory.
- A newly remembered address wakes discovery immediately; otherwise the remembered
  set is re-read every 30 seconds.

In practice the first contact comes from a desktop: its inventory contains the phone,
it probes the phone, the phone accepts the connection because it arrived through the
tunnel, remembers the desktop and probes back. After that the phone finds the desktop
by itself, including after either app restarts. Two phones cannot discover each other
over Tailscale, because neither can make the first contact. This arrived in 2.0.1;
see the [release notes](../releases/v2.0.1.md).

## Probing candidates

The same scheduler runs on every platform.

- A sweep takes at most 16 candidates that are not already confirmed, and probes 4 at
  a time. Candidates never probed come first, then the least recently tried, so a
  large tailnet cannot starve later addresses.
- A selected candidate is not tried again for 30 seconds. After a failed probe the
  wait is 60 seconds, then 2 minutes, which is the maximum. A device that starts
  LanDrop on an already-connected tailnet node is therefore found within about two
  minutes without any route change. **Rescan** restarts discovery and probes at once.
- Between sweeps discovery sleeps until the next candidate is due (1 to 30 seconds)
  and wakes early when the inventory changes.
- **Reciprocal hint.** When an accepted Tailscale address sends this device a
  `discover`, that address is moved to the front of the queue, at most once per
  30 seconds per address. The device that just started is thus seen promptly by the
  one it probed. The hint only reorders work: the address must still be in the
  inventory and must still answer its own identity probe.
- **Confirmed devices** leave the scheduler. The route monitor described in
  [`protocol.md`](protocol.md#route-monitor) re-probes them every 15 seconds and
  removes a Tailscale address that stops answering.
- **Revocation.** When an address leaves the inventory, the Tailscale route of the
  device that used it is removed immediately, whatever the last probe said. The device
  stays visible if it still has a LAN address; saved history is never affected.
- When the inventory only gains addresses, a running sweep continues. Any removal, or
  a new generation on Windows, aborts the sweep's probes and starts over.

## Accepting connections

The listener accepts a connection from a `100.64.0.0/10` source only if:

- **Windows:** the connection arrived on one of this device's Tailscale addresses
  and the source is a current candidate not classified as a service node. The route
  binding is checked again when the session starts and after every frame; a change
  ends the session with "Tailscale route changed during incoming session".
- **Other platforms:** the source is in the current inventory, or the connection
  arrived on this device's own tunnel address (an interface named `tun*`,
  `tailscale*` or `utun*` holding a Tailscale address) from another Tailscale
  address. Tailscale only delivers packets to the tunnel address from tailnet nodes
  its policy allows; a neighbour behind the same carrier-grade NAT cannot reach it.
  A macOS or Linux desktop without the Tailscale CLI can therefore still be
  contacted, although it cannot look for tailnet devices itself.

A connection from a `100.64.0.0/10` address that meets neither condition, for example
one that reaches a phone's cellular address from a carrier-grade NAT neighbour, is
refused.

## Sending on Windows

Outgoing Tailscale connections bind the socket to the local Tailscale address before
connecting, so traffic leaves through the verified adapter. The binding is compared
before the connection, after it, and around every frame and data chunk; if it changed,
the operation fails with "Tailscale route changed" and nothing further is sent on that
socket. This is route validation. It relies on Windows' default strong-host
behaviour and has not been qualified for machines where an administrator enabled
weak-host forwarding or added custom routes for the range.

## Limits

- IPv4 only. A tailnet that gives this device only IPv6, or Windows routes that
  aggregate IPv4 peers, cannot be used for discovery. LanDrop reports that instead of
  expanding a range or falling back to the Tailscale CLI on Windows.
- The Windows adapter GUID and the per-peer `/32` route shape are implementation
  details of the Tailscale client, not a documented inventory interface. They were
  checked against Tailscale 1.102.4 in September 2026 (sources below); a client
  release that changes either would make discovery report unavailable.
- An identity probe proves that something answering as LanDrop is reachable at an
  address. It is not pairing, and the UUID it returns is not a secret.
- Tailnet policy and host firewalls must allow TCP `29171`. LanDrop changes neither,
  apart from the explicit Windows Firewall helper described in the
  [guide](../guides/tailscale.md#windows-firewall).
- Whether a Tailscale path is direct or relayed is Tailscale's business and is not
  shown; the "Tailscale" label names the route LanDrop uses, nothing more.

## Background and evidence (September 2026)

This section is a historical record. It explains why the Windows path looks the way
it does and what was measured at the time; none of it is re-verified by the current
code or tests.

- The 1.7.0 source ran `tailscale status --json` every 15 seconds on Windows. The
  [incident record](../archive/tailscale-incident-2026-09.md) documents the client
  profile cycling this caused; it does not establish the complete cause of the
  internet outage reported at the time. Windows discovery was then paused, and an
  intermediate private-directory prototype, described in the
  [earlier design study](../archive/tailscale-discovery-design.md), was rejected
  without being shipped. On Windows a LocalAPI request can take part in profile
  ownership under some conditions; the route-based design avoids that lifecycle
  entirely instead of depending on those conditions.
- On 2026-09-18 the owner's workstation had 540 `/32` routes in the range on the
  Tailscale adapter and no `/10`. An isolated run of the route inventory classified
  538 remote candidates (533 Mullvad, five ordinary, none unresolved) without opening
  a TCP connection to any of them. That shows the inventory running on one machine; it
  says nothing about two-device delivery.
- What was and was not tested for the releases that shipped this is in the
  [1.8.0 verification record](../releases/verification/v1.8.0-verification.md) and the
  [1.8.0-beta.2 notes](../archive/untagged-releases/v1.8.0-beta.2.md). Two-PC use
  across different internet connections and coexistence with a Mullvad exit node were
  not verified there.

Primary sources consulted on 2026-09-18:

- Tailscale 1.102.4:
  [route selection](https://github.com/tailscale/tailscale/blob/v1.102.4/ipn/ipnlocal/local.go)
  (`shouldUseOneCGNATRoute`),
  [route aggregation](https://github.com/tailscale/tailscale/blob/v1.102.4/net/routemanager/routemanager.go),
  [Windows adapter identity](https://github.com/tailscale/tailscale/blob/v1.102.4/net/tstun/tun_windows.go),
  [LocalAPI request lifecycle](https://github.com/tailscale/tailscale/blob/v1.102.4/ipn/ipnserver/server.go),
  [reverse DNS](https://github.com/tailscale/tailscale/blob/v1.102.4/net/dns/resolver/tsdns.go).
- Tailscale documentation:
  [Mullvad exit nodes](https://tailscale.com/docs/features/exit-nodes/mullvad-exit-nodes),
  [Quad100](https://tailscale.com/docs/reference/quad100).
- Windows:
  [route snapshots](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-getipforwardtable2),
  [route notifications](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-notifyroutechange2).
