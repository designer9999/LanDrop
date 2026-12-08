# Local Windows network diagnostics

`scripts/Collect-LanDropNetworkDiagnostics.ps1` records what Windows reports about
its network while a connection problem is happening. Run it yourself, at the time of
the problem. It needs Windows PowerShell 5.1 and no administrator access. It does not
open or control LanDrop, Tailscale, Mullvad or any other VPN.

For problems finding or reaching a device over Tailscale, start with the
[Tailscale guide](tailscale.md); this capture is for when the network or internet
connection itself misbehaves.

## Running a capture

From the repository directory in Windows PowerShell:

```powershell
powershell.exe -NoProfile -File .\scripts\Collect-LanDropNetworkDiagnostics.ps1
```

| Parameter | Default | Allowed | Meaning |
| --- | --- | --- | --- |
| `-DurationSeconds` | `120` | 10 to 120 | How long to keep sampling |
| `-SampleIntervalSeconds` | `10` | 1 to 30 | Time between the start of one sample and the next |
| `-OutputDirectory` | `%LOCALAPPDATA%\LanDrop\Diagnostics` | any writable folder | Where the report is written |

The capture runs for up to the requested duration, plus a small allowance to stop its
own timed-out helpers and save the report. A short smoke capture:

```powershell
powershell.exe -NoProfile -File .\scripts\Collect-LanDropNetworkDiagnostics.ps1 -DurationSeconds 10
```

If Windows blocks the script under your execution policy, the capture has not started.
Do not change machine policy just to collect a report; ask your administrator how to
run the reviewed local script.

## What is recorded

Each sample contains:

- **Processes:** names and PIDs of `landrop`, `tailscaled` and `tailscale-ipn` only.
  No command lines and no other processes.
- **Adapters:** name, description, index, status and link speed.
- **IP interfaces:** connection state, metric and DHCP setting per address family.
- **Default routes:** the IPv4 and IPv6 default routes and the split-default `/1`
  routes that some VPNs install, with next hop, metric and state.
- **DNS configuration:** the DNS servers configured per interface.
- **DNS probes:** whether `github.com` and `tailscale.com` resolve, and to which
  addresses.
- **HTTPS probes:** an HTTPS `HEAD` request to each of the two sites with `curl.exe`.
  The response body is discarded, redirects are not followed and certificate
  verification stays enabled. The HTTP status, the curl exit code and the elapsed time
  are kept.

Samples repeat at the sample interval. Slow checks use up their own timeout, so fewer
samples may fit into a capture, and a 10-second capture can end before every probe
has run; those entries are marked `deadline_reached`. Each check has its own timeout
and runs independently: an unavailable cmdlet or a failed internet connection does
not prevent the other results from being saved. Raw error output is not recorded,
only the error type.

The script never invokes the Tailscale CLI or LocalAPI, including `tailscale status`.
It does not read Tailscale logs or profiles, open VPN windows, capture packets, upload
anything, change DNS, firewall or VPN settings, or stop existing applications. The
only processes it may terminate are helpers it started itself whose timeout expired.

## Where the report goes

Reports are timestamped JSON files:

```text
%LOCALAPPDATA%\LanDrop\Diagnostics\network-<timestamp>-<id>.json
```

This is a diagnostics folder, not LanDrop's application data. The script prints the
exact path. To choose another folder:

```powershell
powershell.exe -NoProfile -File .\scripts\Collect-LanDropNetworkDiagnostics.ps1 -OutputDirectory 'D:\Diagnostics\LanDrop'
```

No installer or third-party package is needed. If `curl.exe` is not available, HTTPS
probes are marked `curl_unavailable` and everything else continues.

The report is created when the capture starts and replaced atomically after every
sample. `completionStatus` is `in_progress` until the final save sets it to
`complete` or `failed`. If the capture is interrupted, the last saved report remains
and the unfinished sample may be missing; a file with the same name plus `.tmp` can be
left behind if the interruption happened during a write. Leave the capture running
until it prints the saved path.

## Reading a report

Every record has a UTC timestamp, a `kind`, a `status` and its data.

| Status | Meaning |
| --- | --- |
| `resolved` | The DNS probe returned addresses for the site |
| `http_response` | The site answered over HTTPS; read `httpStatus` separately for the HTTP result |
| `failed` | The probe ran and did not succeed |
| `timeout` | The check did not finish within its own limit |
| `unavailable` | A local collector could not run or returned nothing |
| `deadline_reached` | The capture ended before this check started |
| `curl_unavailable` | `curl.exe` was not found |
| `invalid_output` | A snapshot helper printed something that was not a record |

A timeout can include PowerShell and module start-up time, especially in a short
capture. It does not by itself show that a VPN caused a failure.

Compare timestamps, interface state, route changes, DNS configuration and the two
independent site probes. These observations cannot show which application changed a
network setting, or whether Tailscale was connected to a particular profile; the
script deliberately stays away from the Tailscale interfaces that could disturb the
problem being investigated.

## Before sharing a report

The JSON can reveal interface names, private gateway addresses, DNS server addresses
and which of the three named processes were running. Read it before you share it. It
contains no credentials, chat content, files, raw logs, full process list, public-IP
lookup or packet data. The requests to the two sites do disclose your connection's
source address to those sites, as any visit would. Reports stay on the computer until
you share or delete them.

## Verification record

The script has no automated test. On 2026-09-11 it was run by hand in Windows
PowerShell 5.1: a 10-second capture produced valid JSON with all five snapshot kinds
and both DNS and HTTPS targets, and a second capture with an unreachable proxy set
only inside the test process recorded both HTTPS failures and still completed. No
Windows proxy setting or VPN configuration was changed. This is a dated record, not a
statement about later Windows or PowerShell versions.
