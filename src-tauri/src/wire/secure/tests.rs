use super::*;
use crate::test_support::{TestDevice, tcp_pair};
use std::net::Ipv4Addr;
use tokio::net::TcpListener;
use tokio_rustls::rustls::{CipherSuite, NamedGroup, ProtocolVersion};

async fn session(
    sender: &Security,
    receiver: &Security,
    expected: Uuid,
) -> (Result<Connection, AppError>, Result<Incoming, AppError>) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    tokio::join!(
        sender.connect(listener.local_addr().unwrap(), expected),
        async {
            let (stream, _) = listener.accept().await.unwrap();
            receiver.accept(stream).await
        }
    )
}

async fn establish(sender: &Security, receiver: &Security) -> (Connection, Connection) {
    let (outgoing, incoming) = session(sender, receiver, receiver.id).await;
    let outgoing = outgoing.unwrap();
    let Incoming::Transfer(incoming, id) = incoming.unwrap() else {
        panic!("missing transfer")
    };
    assert_eq!(id, sender.id.to_string());
    (outgoing, incoming)
}

#[tokio::test]
async fn first_use_is_automatic_and_pins_survive_restart_in_both_directions() {
    let (a, b) = TestDevice::pair();
    assert_ne!(a.security.tls.key, b.security.tls.key);
    drop(establish(&a.security, &b.security).await);
    let a2 = Security::open(&a.dir, a.id).unwrap();
    let b2 = Security::open(&b.dir, b.id).unwrap();
    assert!(a2.pins.check(b.id, b2.tls.key).unwrap().is_some());
    assert!(b2.pins.check(a.id, a2.tls.key).unwrap().is_some());
    drop(establish(&b2, &a2).await);
}

#[tokio::test]
async fn a_different_key_cannot_send_or_receive_as_the_same_device() {
    let (a, b) = TestDevice::pair();
    let other = TestDevice::new(b.id);
    drop(establish(&a.security, &b.security).await);
    let (out, listener) = session(&a.security, &other.security, b.id).await;
    assert!(matches!(out, Err(AppError::Security(_))));
    assert!(!matches!(listener, Ok(Incoming::Transfer(..))));
    let (out, listener) = session(&other.security, &a.security, a.id).await;
    assert!(matches!(out, Err(AppError::Security(_))));
    assert!(matches!(listener, Err(AppError::Security(_))));
    drop(establish(&a.security, &b.security).await);
}

#[tokio::test]
async fn route_with_wrong_uuid_cannot_create_a_binding() {
    let (a, b) = TestDevice::pair();
    let wrong = Uuid::new_v4();
    let (out, listener) = session(&a.security, &b.security, wrong).await;
    assert!(matches!(out, Err(AppError::Connection(_))));
    assert!(!matches!(listener, Ok(Incoming::Transfer(..))));
    assert!(
        a.security
            .pins
            .check(wrong, b.security.tls.key)
            .unwrap()
            .is_none()
    );
    assert!(
        b.security
            .pins
            .check(a.id, a.security.tls.key)
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn concurrent_first_use_cannot_replace_a_pin() {
    let (a, b) = TestDevice::pair();
    let alternate = TestDevice::new(b.id);
    let pins = &a.security.pins;
    let (first, second) = tokio::join!(
        pins.remember(b.id, b.security.tls.key),
        pins.remember(b.id, alternate.security.tls.key)
    );
    assert_ne!(first.is_ok(), second.is_ok());
    let winner = if first.is_ok() {
        b.security.tls.key
    } else {
        alternate.security.tls.key
    };
    let reloaded = Security::open(&a.dir, a.id).unwrap();
    assert!(reloaded.pins.check(b.id, winner).unwrap().is_some());
    assert!(reloaded.pins.check(Uuid::new_v4(), winner).is_err());
}

#[tokio::test]
async fn forgetting_revokes_active_sessions_and_only_that_peer() {
    let (a, b) = TestDevice::pair();
    let other = TestDevice::new(Uuid::new_v4());
    let (mut active, _) = establish(&a.security, &b.security).await;
    drop(establish(&a.security, &other.security).await);
    a.security.forget(b.id).await.unwrap();
    assert!(matches!(
        active.send_message(&Message::Done).await,
        Err(AppError::Security(_))
    ));
    let reloaded = Security::open(&a.dir, a.id).unwrap();
    assert!(
        reloaded
            .pins
            .check(b.id, b.security.tls.key)
            .unwrap()
            .is_none()
    );
    assert!(
        reloaded
            .pins
            .check(other.id, other.security.tls.key)
            .unwrap()
            .is_some()
    );
}

#[test]
fn corrupt_or_missing_key_material_never_resets_trust() {
    for name in [KEY_FILE, TRUST_FILE] {
        let a = TestDevice::new(Uuid::new_v4());
        let path = a.dir.join(PRIVATE_DIR).join(name);
        std::fs::write(&path, b"invalid").unwrap();
        assert!(Security::open(&a.dir, a.id).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"invalid");
        std::fs::remove_file(&path).unwrap();
        assert!(Security::open(&a.dir, a.id).is_err());
        assert!(!path.exists());
    }
}

#[tokio::test]
async fn failed_pin_write_never_releases_a_transfer_connection() {
    let (a, b) = TestDevice::pair();
    let path = b.dir.join(PRIVATE_DIR).join(TRUST_FILE);
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    let (out, listener) = session(&a.security, &b.security, b.id).await;
    assert!(out.is_err() && listener.is_err());
    assert!(
        b.security
            .pins
            .check(a.id, a.security.tls.key)
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn old_sender_never_gets_the_go_ahead_and_discovery_cannot_carry_content() {
    let (a, b) = TestDevice::pair();
    let (mut client, server) = tcp_pair().await;
    client.write_all(a.id.as_bytes()).await.unwrap();
    assert!(matches!(
        b.security.accept(server).await,
        Ok(Incoming::Closed)
    ));
    let mut reply = Vec::new();
    client.read_to_end(&mut reply).await.unwrap();
    assert!(reply.is_empty());
    let (mut client, server) = tcp_pair().await;
    client.write_all(PROBE).await.unwrap();
    client
        .write_all(
            &encode_frame(&Message::File {
                name: "sample.txt".into(),
                size: 128,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    assert!(b.security.accept(server).await.is_err());
    assert!(
        b.security
            .pins
            .check(a.id, a.security.tls.key)
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn an_old_receiver_never_gets_a_plaintext_fallback() {
    let (a, b) = TestDevice::pair();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let old = async {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut first = [0; 16];
        socket.read_exact(&mut first).await.unwrap();
        assert_eq!(&first, TRANSFER);
        socket.write_all(b.id.as_bytes()).await.unwrap();
        socket.shutdown().await.unwrap();
    };
    let (out, _) = tokio::join!(
        a.security.connect(listener.local_addr().unwrap(), b.id),
        old
    );
    assert!(out.is_err());
    assert!(
        a.security
            .pins
            .check(b.id, b.security.tls.key)
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn hybrid_tls_hides_file_metadata_and_content_and_detects_modified_records() {
    let (a, b) = TestDevice::pair();
    let (left, right) = tokio::io::duplex(65536);
    let (client, server) = tokio::join!(
        a.security
            .tls
            .client
            .connect(ServerName::IpAddress(Ipv4Addr::LOCALHOST.into()), left),
        b.security.tls.server.accept(right)
    );
    let (mut client, mut server) = (client.unwrap(), server.unwrap());
    let state = client.get_ref().1;
    assert_eq!(state.protocol_version(), Some(ProtocolVersion::TLSv1_3));
    assert_eq!(
        state.negotiated_key_exchange_group().unwrap().name(),
        NamedGroup::X25519MLKEM768
    );
    assert!(matches!(
        state.negotiated_cipher_suite().unwrap().suite(),
        CipherSuite::TLS13_AES_256_GCM_SHA384 | CipherSuite::TLS13_CHACHA20_POLY1305_SHA256
    ));
    let name = "private-test-attachment.bin";
    let content = b"unique test file content that must not appear on the wire";
    let mut data = encode_frame(&Message::File {
        name: name.into(),
        size: content.len() as u64,
    })
    .unwrap();
    data.extend_from_slice(content);
    client.write_all(&data).await.unwrap();
    client.flush().await.unwrap();
    // Inspect only our in-memory TLS record, before the receiving TLS engine.
    let (wire, receiver) = server.get_mut();
    let mut record = [0u8; 2048];
    let length = wire.read(&mut record).await.unwrap();
    let ciphertext = &mut record[..length];
    assert!(ciphertext.len() > data.len());
    for secret in [name.as_bytes(), content.as_slice()] {
        assert!(
            !ciphertext
                .windows(secret.len())
                .any(|bytes| bytes == secret)
        );
    }
    *ciphertext.last_mut().unwrap() ^= 1;
    receiver.read_tls(&mut &ciphertext[..]).unwrap();
    assert!(receiver.process_new_packets().is_err());
}

#[tokio::test]
async fn a_large_attachment_crosses_tls_records_and_chunk_boundaries_intact() {
    use crate::wire::frame::CHUNK_SIZE;
    let (a, b) = TestDevice::pair();
    let (mut outgoing, mut incoming) = establish(&a.security, &b.security).await;
    let content = (0..CHUNK_SIZE * 9 + 37)
        .map(|i| (i % 251) as u8)
        .collect::<Vec<_>>();
    let send = async {
        for part in content.chunks(CHUNK_SIZE) {
            outgoing.write_file_chunk(part).await.unwrap();
        }
        outgoing.send_message(&Message::Done).await.unwrap();
    };
    let receive = async {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        let mut received = vec![0; content.len()];
        let mut offset = 0;
        while offset < received.len() {
            offset += incoming
                .recv_raw_until(&mut received[offset..], deadline)
                .await
                .unwrap()
                .unwrap();
        }
        assert_eq!(received, content);
        assert!(matches!(
            incoming.recv_message().await.unwrap(),
            Some(Message::Done)
        ));
    };
    tokio::join!(send, receive);
}
