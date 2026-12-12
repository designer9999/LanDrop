//! Inbound sessions: the listener, the acceptor, and the dispatch of each
//! admitted connection to the probe it answers or the unit it carries.

use std::net::{IpAddr, Ipv4Addr, SocketAddrV4};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::net::{TcpListener, TcpStream};
use tokio::time;
use tokio_util::sync::CancellationToken;

use super::ack::send_ack;
use super::admission::{SessionLimiter, SessionPermit, SessionStage};
use super::unit::InboundUnit;
use crate::discovery::netif::is_current_lan_peer_ip;
use crate::discovery::registry::PeerRegistry;
use crate::discovery::tailnet;
use crate::error::AppError;
use crate::events::{self, LogLevel};
use crate::settings::ReceiveSettingsStore;
use crate::wire::conn::Connection;
use crate::wire::frame::{Message, TCP_PORT, encode_frame, local_caps};
use crate::wire::secure::{Incoming, Security};
use tokio::io::AsyncWriteExt;

/// Binding the listener: a previous instance (update restart) may hold the
/// port for a few seconds.
pub(crate) const BIND_ATTEMPTS: u32 = 5;
pub(crate) const BIND_RETRY_DELAY: Duration = Duration::from_millis(800);

/// Bind the transfer listener, retrying while an earlier instance releases
/// the port. The error is returned to whoever started the service: a device
/// that cannot listen must not look healthy.
pub(crate) async fn bind_listener(
    address: SocketAddrV4,
    attempts: u32,
    retry_delay: Duration,
    mut log: impl FnMut(LogLevel, &str),
) -> Result<TcpListener, AppError> {
    let mut attempt = 1;
    loop {
        match TcpListener::bind(address).await {
            Ok(listener) => {
                log(
                    LogLevel::Success,
                    &format!("TCP listener on port {}", address.port()),
                );
                return Ok(listener);
            }
            Err(error) if attempt < attempts => {
                log(
                    LogLevel::Warn,
                    &format!("TCP bind retry {attempt}/{attempts}: {error}"),
                );
                attempt += 1;
                time::sleep(retry_delay).await;
            }
            Err(error) => {
                let error = AppError::io(
                    format!(
                        "Cannot listen on TCP port {} after {attempts} attempts",
                        address.port()
                    ),
                    error,
                );
                log(LogLevel::Error, &error.to_string());
                return Err(error);
            }
        }
    }
}

/// What `LanService::start` hands a discovery run for accepting sessions.
pub(crate) struct InboundGate {
    pub(crate) security: Arc<Security>,
    /// Already bound: `start` reports a bind failure to its caller.
    pub(crate) listener: TcpListener,
    pub(crate) sessions: Arc<SessionLimiter>,
    /// Cancelled when the app quits. Every session is dropped, which removes
    /// its part file and closes its connection.
    pub(crate) shutdown: CancellationToken,
    /// True while a listener is bound; `get_status` reports it.
    pub(crate) listening: Arc<AtomicBool>,
}

/// What every inbound session of one discovery run works with.
#[derive(Clone)]
pub(crate) struct SessionContext {
    pub(crate) handle: AppHandle,
    pub(crate) settings: ReceiveSettingsStore,
    pub(crate) registry: PeerRegistry,
    /// The addresses the tailnet inventory lists; the tailnet loop keeps it.
    #[cfg(not(target_os = "windows"))]
    pub(crate) tailnet_ips: Arc<tokio::sync::Mutex<std::collections::HashSet<Ipv4Addr>>>,
    /// Tailnet addresses that probed this device, for a probe in return.
    pub(crate) tailnet_hints: tokio::sync::mpsc::Sender<Ipv4Addr>,
    pub(crate) alias_rx: tokio::sync::watch::Receiver<String>,
    pub(crate) device_type: String,
    pub(crate) security: Arc<Security>,
    /// Cancelled when this discovery run stops.
    pub(crate) cancel: CancellationToken,
}

/// Accept TCP sessions until the discovery run is cancelled. Each admitted
/// connection becomes a task of its own.
pub(crate) async fn accept_sessions(gate: InboundGate, context: SessionContext) {
    let InboundGate {
        security: _,
        listener,
        sessions,
        shutdown,
        listening,
    } = gate;
    let mut listener: Option<TcpListener> = Some(listener);
    let mut consecutive_errors: u32 = 0;
    let mut last_capacity_warning: Option<Instant> = None;

    loop {
        // If accept keeps failing, the socket is dead (network change, sleep/wake).
        // Release the old socket first: binding the same port while it is still
        // held can never succeed.
        if consecutive_errors >= 5 {
            events::lan_log(
                &context.handle,
                LogLevel::Warn,
                "TCP listener unhealthy — rebinding...",
            );
            listener = None;
            listening.store(false, Ordering::Relaxed);
            match TcpListener::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, TCP_PORT)).await {
                Ok(new_listener) => {
                    listener = Some(new_listener);
                    listening.store(true, Ordering::Relaxed);
                    consecutive_errors = 0;
                    events::lan_log(
                        &context.handle,
                        LogLevel::Success,
                        "TCP listener rebound successfully",
                    );
                }
                Err(e) => {
                    events::lan_log(
                        &context.handle,
                        LogLevel::Error,
                        &format!("TCP rebind failed: {}", e),
                    );
                    tokio::select! {
                        _ = context.cancel.cancelled() => break,
                        _ = time::sleep(Duration::from_secs(3)) => {}
                    }
                    continue;
                }
            }
        }
        let Some(active_listener) = listener.as_ref() else {
            consecutive_errors = consecutive_errors.max(5);
            continue;
        };

        let accepted = tokio::select! {
            _ = context.cancel.cancelled() => break,
            accepted = active_listener.accept() => accepted,
        };
        match accepted {
            Ok((stream, addr)) => {
                consecutive_errors = 0;
                // Every connection starts in the probe pool; it moves to
                // the transfer pool when its first frame starts a unit.
                let Some(permit) = sessions.try_admit(SessionStage::Pending, addr.ip()) else {
                    if last_capacity_warning.is_none_or(|at| at.elapsed() >= Duration::from_secs(5))
                    {
                        events::lan_log(
                            &context.handle,
                            LogLevel::Warn,
                            &format!("Incoming connection limit reached; refused {}", addr.ip()),
                        );
                        last_capacity_warning = Some(Instant::now());
                    }
                    drop(stream);
                    continue;
                };
                spawn_session(stream, permit, &sessions, &shutdown, &context);
            }
            Err(_) => {
                consecutive_errors += 1;
                // Back off so a persistent accept error cannot spin a core.
                let backoff = Duration::from_millis(50 * u64::from(consecutive_errors.min(10)));
                tokio::select! {
                    _ = context.cancel.cancelled() => break,
                    _ = time::sleep(backoff) => {}
                }
            }
        }
    }
    // The listener closes with this task.
    listening.store(false, Ordering::Relaxed);
}

/// Run one admitted connection as a task of its own, until its session ends
/// or the app quits.
fn spawn_session(
    stream: TcpStream,
    permit: SessionPermit,
    sessions: &Arc<SessionLimiter>,
    shutdown: &CancellationToken,
    context: &SessionContext,
) {
    let task = sessions.track_task();
    let sessions = sessions.clone();
    let shutdown = shutdown.clone();
    let context = context.clone();

    tokio::spawn(async move {
        // Dropped last, after the session and everything it owns.
        let _task = task;
        let session = handle_incoming_session(stream, &context, &sessions, permit);
        let outcome = tokio::select! {
            biased;
            // The app is quitting: dropping the session removes
            // its part file and closes the connection, so the
            // sender sees the failure.
            _ = shutdown.cancelled() => return,
            outcome = session => outcome,
        };
        if let Err(e) = outcome {
            events::lan_log(
                &context.handle,
                LogLevel::Error,
                &format!("Incoming session error: {e}"),
            );
        }
    });
}

/// Handle a single incoming TCP session: identify the peer, answer a probe or
/// receive the session's one unit, close. `admission` is the session's slot
/// in the probe pool.
async fn handle_incoming_session(
    stream: TcpStream,
    context: &SessionContext,
    sessions: &Arc<SessionLimiter>,
    admission: SessionPermit,
) -> Result<(), AppError> {
    // Extract sender IP before moving stream into Connection
    let sender_addr = stream
        .peer_addr()
        .map_err(|e| AppError::io("Failed to read peer address", e))?;
    let sender_ip = sender_addr.ip().to_string();

    #[cfg(target_os = "windows")]
    let allowed_tailnet = match (stream.local_addr().map(|addr| addr.ip()), sender_addr.ip()) {
        (Ok(IpAddr::V4(local)), IpAddr::V4(remote)) => {
            tailnet::windows::inbound_allowed(local, remote)
        }
        _ => false,
    };
    #[cfg(not(target_os = "windows"))]
    let allowed_tailnet = match (stream.local_addr().map(|addr| addr.ip()), sender_addr.ip()) {
        (Ok(IpAddr::V4(local)), IpAddr::V4(ip)) => {
            let known = context.tailnet_ips.lock().await.contains(&ip);
            // Phones (and desktops without the Tailscale CLI) have no peer list;
            // a connection to our own tunnel address came through Tailscale.
            let tunnel =
                !known && tailnet::arrived_over_tunnel(local, ip, tailnet::local_tunnel_ipv4());
            #[cfg(any(target_os = "android", target_os = "ios"))]
            if tunnel {
                tailnet::mobile::remember(ip);
            }
            known || tunnel
        }
        (_, IpAddr::V4(ip)) => context.tailnet_ips.lock().await.contains(&ip),
        _ => false,
    };
    #[cfg(target_os = "windows")]
    let incoming_binding = match sender_addr.ip() {
        IpAddr::V4(ip) if allowed_tailnet => tailnet::windows::binding_for(ip),
        _ => None,
    };
    if !is_current_lan_peer_ip(&sender_ip) && !allowed_tailnet {
        return Err(AppError::connection(format!(
            "Rejected connection from {sender_ip}: outside the current LAN and connected tailnet"
        )));
    }

    let incoming = context.security.accept(stream).await?;
    #[cfg(target_os = "windows")]
    let check_tailnet_binding = || -> Result<(), AppError> {
        if allowed_tailnet {
            let current = match sender_addr.ip() {
                IpAddr::V4(ip) => tailnet::windows::binding_for(ip),
                _ => None,
            };
            if incoming_binding.is_none() || incoming_binding != current {
                return Err(AppError::connection(
                    "Tailscale route changed during incoming session",
                ));
            }
        }
        Ok(())
    };
    #[cfg(target_os = "windows")]
    check_tailnet_binding()?;
    let (mut conn, sender_id) = match incoming {
        Incoming::Closed => return Ok(()),
        Incoming::Discovery(stream) => {
            return answer_discover(stream, context, allowed_tailnet, sender_addr.ip()).await;
        }
        Incoming::Transfer(conn, sender_id) => (conn, sender_id),
    };
    let first_message = match conn.recv_message().await? {
        None => return Ok(()),
        Some(Message::Discover) => {
            return Err(AppError::protocol("Discovery is separate from transfers"));
        }
        Some(Message::Identity { .. }) => {
            return Err(AppError::protocol("Unexpected identity response"));
        }
        Some(Message::Done) => return Ok(()),
        Some(Message::Ack { .. }) => {
            return Err(AppError::protocol(
                "Unexpected acknowledgement without a transfer",
            ));
        }
        Some(message) => message,
    };

    // The first frame starts a unit, so this is a transfer and no longer a
    // probe: it takes a transfer slot and gives its probe slot back. Probes
    // returned above and never reach this point.
    let Some(_transfer) = sessions.try_admit(SessionStage::Transfer, sender_addr.ip()) else {
        refuse_busy(&mut conn, &first_message).await;
        return Err(AppError::connection(format!(
            "Rejected transfer from {sender_ip}: incoming transfer limit reached"
        )));
    };
    drop(admission);

    // Output folder: per-peer override → global default → Downloads
    let destination = context.settings.destination_for(&sender_id).await;

    // Register the sender in the peer registry so that a reply can reach it.
    // The session authenticated the key, not a listening socket at this
    // address. Inbound addresses remain fallback routes.
    let sender = context
        .registry
        .record_inbound(&sender_id, &sender_ip, || {
            #[cfg(target_os = "windows")]
            check_tailnet_binding()?;
            if context.cancel.is_cancelled() {
                return Err(AppError::connection(
                    "Discovery stopped before the incoming session started",
                ));
            }
            Ok(())
        })
        .await?;

    #[cfg(target_os = "windows")]
    check_tailnet_binding()?;
    let mut unit = InboundUnit {
        conn: &mut conn,
        handle: &context.handle,
        sender_id: &sender_id,
        sender_alias: &sender.alias,
        destination: &destination,
    };
    unit.receive(first_message).await?;
    #[cfg(target_os = "windows")]
    check_tailnet_binding()?;
    Ok(())
}

/// Answer a discovery probe with this device's identity.
async fn answer_discover(
    mut stream: TcpStream,
    context: &SessionContext,
    allowed_tailnet: bool,
    sender: IpAddr,
) -> Result<(), AppError> {
    let alias = context.alias_rx.borrow().clone();
    let frame = encode_frame(&Message::Identity {
        app: "LanDrop".into(),
        alias,
        device_type: context.device_type.to_string(),
        caps: local_caps(),
    })?;
    time::timeout(Duration::from_secs(3), stream.write_all(&frame))
        .await
        .map_err(|_| AppError::timeout("Discovery response timed out"))??;
    // A bounded reciprocal hint makes app startup visible even when
    // the friend's Tailscale route existed throughout our backoff.
    // Only a successful reverse listener probe can publish the peer.
    if allowed_tailnet && let IpAddr::V4(ip) = sender {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the hint channel is bounded and lossy by design"
        )]
        let _ = context.tailnet_hints.try_send(ip);
    }
    Ok(())
}

/// The id under which a unit that cannot be received is refused; `None` for
/// units that carry no id (1.8.x senders, bare files).
fn unit_id(first_message: &Message) -> Option<&str> {
    match first_message {
        Message::Text { id, .. } | Message::Batch { id, .. } => id.as_deref(),
        Message::Chat { id, .. } => Some(id.as_str()),
        _ => None,
    }
}

/// How long a refused text or chat sender is given to finish its unit.
const REFUSAL_DRAIN: Duration = Duration::from_secs(2);

/// Every transfer slot is taken: tell the sender, if its unit has an id.
async fn refuse_busy(conn: &mut Connection, first_message: &Message) {
    let Some(id) = unit_id(first_message) else {
        return;
    };
    // A text or chat sender has written its `done` and waits for the ack.
    // Read the `done` first: closing with it unread resets the connection,
    // which can discard the refusal before the sender reads it, and a 2.0.x
    // sender takes a reset after `done` for "sent". A batch sender is still
    // streaming and sees the close as a failure either way.
    if matches!(first_message, Message::Text { .. } | Message::Chat { .. }) {
        let drained = time::timeout(REFUSAL_DRAIN, super::unit::expect_unit_end(conn, true)).await;
        if !matches!(drained, Ok(Ok(()))) {
            tracing::debug!("a refused sender did not end its unit");
        }
    }
    // Best effort.
    crate::logging::debug_on_err(
        send_ack(conn, id, Err("receiver is busy")).await,
        "tell a sender that the receiver is busy",
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "current_thread")]
    async fn a_refused_text_sender_reads_the_refusal_after_its_done() {
        let (client, server) = crate::test_support::tcp_pair().await;
        let mut sender = Connection::from_stream(client);
        let mut receiver = Connection::from_stream(server);
        // A 2.0.x sender writes its whole unit and then waits for the ack.
        // A reset in place of the ack is "sent" to it: a lost message that
        // shows a check mark.
        sender
            .send_message(&Message::Text {
                text: "hi".into(),
                id: Some("m1".into()),
                reply_to: None,
                reply_preview: None,
                sent_at: None,
            })
            .await
            .unwrap();
        sender.send_message(&Message::Done).await.unwrap();

        let first = receiver.recv_message().await.unwrap().unwrap();
        refuse_busy(&mut receiver, &first).await;
        drop(receiver);

        match sender.recv_message().await {
            Ok(Some(Message::Ack { id, ok, error })) => {
                assert_eq!(id, "m1");
                assert!(!ok);
                assert_eq!(error.as_deref(), Some("receiver is busy"));
            }
            other => panic!("the refusal was lost: {other:?}"),
        }
        // Closed cleanly, not reset with the sender's `done` unread.
        assert!(matches!(sender.recv_message().await, Ok(None)));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_port_that_cannot_be_bound_is_an_error_for_the_caller() {
        // Another listener (an old instance, another program) holds the port.
        let holder = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let std::net::SocketAddr::V4(address) = holder.local_addr().unwrap() else {
            panic!("expected an IPv4 listener");
        };
        let mut log = Vec::new();
        let error = bind_listener(
            address,
            3,
            std::time::Duration::from_millis(1),
            |level, text| log.push((level, text.to_string())),
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(error.contains(&address.port().to_string()), "{error}");
        assert!(error.starts_with("Cannot listen on TCP port "), "{error}");
        assert_eq!(log.len(), 3, "{log:?}");
        assert_eq!(log[2], (LogLevel::Error, error));

        // Once the port is free the same call succeeds.
        drop(holder);
        let listener = bind_listener(address, 3, std::time::Duration::from_millis(1), |_, _| {})
            .await
            .unwrap();
        assert_eq!(listener.local_addr().unwrap().port(), address.port());
    }

    fn text_unit(id: Option<&str>) -> Message {
        Message::Text {
            text: "hello".into(),
            id: id.map(str::to_string),
            reply_to: None,
            reply_preview: None,
            sent_at: None,
        }
    }

    #[test]
    fn a_refused_unit_is_named_by_its_id_when_it_has_one() {
        assert_eq!(unit_id(&text_unit(Some("m1"))), Some("m1"));
        // 1.8.x senders send no id and must not be sent an `ack` frame.
        assert_eq!(unit_id(&text_unit(None)), None);
        let batch = |id: Option<&str>| Message::Batch {
            count: 2,
            id: id.map(str::to_string),
            reply_to: None,
            reply_preview: None,
            voice: None,
        };
        assert_eq!(unit_id(&batch(Some("b1"))), Some("b1"));
        assert_eq!(unit_id(&batch(None)), None);
        let chat = Message::Chat {
            kind: "delete".into(),
            id: "m7".into(),
            text: None,
            emoji: None,
        };
        assert_eq!(unit_id(&chat), Some("m7"));
        let file = Message::File {
            name: "a.txt".into(),
            size: 1,
        };
        assert_eq!(unit_id(&file), None);
    }
}
