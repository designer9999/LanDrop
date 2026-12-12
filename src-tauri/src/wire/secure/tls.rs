//! Mutually authenticated TLS 1.3 with RFC 7250 raw public keys. Both sides
//! prove possession during CertificateVerify. Authorizing that key for a
//! particular UUID is a separate, mandatory step in the session gate.

use crate::error::AppError;
use std::sync::Arc;
use tokio::net::TcpStream;
use tokio_rustls::rustls::{
    self, ClientConfig, DigitallySignedStruct, DistinguishedName, Error, ServerConfig,
    SignatureScheme,
    client::{
        AlwaysResolvesClientRawPublicKeys, Resumption,
        danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    },
    crypto::{aws_lc_rs, verify_tls13_signature_with_raw_key},
    pki_types::{
        CertificateDer, PrivatePkcs8KeyDer, ServerName, SubjectPublicKeyInfoDer, UnixTime,
    },
    server::{
        AlwaysResolvesServerRawPublicKeys, NoServerSessionStorage,
        danger::{ClientCertVerified, ClientCertVerifier},
    },
    sign::CertifiedKey,
};
use tokio_rustls::{TlsAcceptor, TlsConnector, TlsStream};

const PROTOCOL: &[u8] = b"landrop/3";
pub(super) type PublicKey = [u8; 32];
pub(super) type Channel = TlsStream<TcpStream>;
const INVALID_KEY: AppError =
    AppError::Security("Invalid LanDrop encryption key. Transfers are blocked.");

// RFC 8410 Ed25519 SubjectPublicKeyInfo, with no algorithm parameters.
// Accept exactly one canonical encoding of the 32-byte key.
fn public_key(der: &[u8]) -> Result<PublicKey, Error> {
    der.strip_prefix(&[
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
    ])
    .and_then(|bytes| bytes.try_into().ok())
    .ok_or(Error::InvalidCertificate(
        rustls::CertificateError::BadEncoding,
    ))
}

#[derive(Debug)]
struct Ed25519;

impl Ed25519 {
    fn check(&self, key: &CertificateDer<'_>, chain: &[CertificateDer<'_>]) -> Result<(), Error> {
        if !chain.is_empty() {
            return Err(Error::InvalidCertificate(
                rustls::CertificateError::BadEncoding,
            ));
        }
        public_key(key.as_ref()).map(|_| ())
    }
}

// The client and server verifier traits require the same signature methods.
macro_rules! signatures {
    () => {
        fn requires_raw_public_keys(&self) -> bool {
            true
        }
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            vec![SignatureScheme::ED25519]
        }
        fn verify_tls12_signature(
            &self,
            _: &[u8],
            _: &CertificateDer<'_>,
            _: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, Error> {
            Err(Error::General("LanDrop requires TLS 1.3".into()))
        }
        fn verify_tls13_signature(
            &self,
            message: &[u8],
            key: &CertificateDer<'_>,
            signature: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, Error> {
            if signature.scheme != SignatureScheme::ED25519 {
                return Err(Error::InvalidCertificate(
                    rustls::CertificateError::BadSignature,
                ));
            }
            verify_tls13_signature_with_raw_key(
                message,
                &SubjectPublicKeyInfoDer::from(key.as_ref()),
                signature,
                &aws_lc_rs::default_provider().signature_verification_algorithms,
            )
        }
    };
}

impl ServerCertVerifier for Ed25519 {
    fn verify_server_cert(
        &self,
        key: &CertificateDer<'_>,
        chain: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        self.check(key, chain)?;
        Ok(ServerCertVerified::assertion())
    }
    signatures!();
}

impl ClientCertVerifier for Ed25519 {
    fn client_auth_mandatory(&self) -> bool {
        true
    }
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }
    fn verify_client_cert(
        &self,
        key: &CertificateDer<'_>,
        chain: &[CertificateDer<'_>],
        _: UnixTime,
    ) -> Result<ClientCertVerified, Error> {
        self.check(key, chain)?;
        Ok(ClientCertVerified::assertion())
    }
    signatures!();
}

pub(super) struct Tls {
    pub(super) key: PublicKey,
    pub(super) server: TlsAcceptor,
    pub(super) client: TlsConnector,
}

impl Tls {
    pub(super) fn new(secret: &[u8]) -> Result<Self, AppError> {
        let signing = aws_lc_rs::sign::any_eddsa_type(&PrivatePkcs8KeyDer::from(secret))
            .map_err(|_| INVALID_KEY)?;
        let spki = signing.public_key().ok_or(INVALID_KEY)?.as_ref().to_vec();
        let key = public_key(&spki).map_err(|_| INVALID_KEY)?;
        let identity = Arc::new(CertifiedKey::new(vec![CertificateDer::from(spki)], signing));
        let mut provider = aws_lc_rs::default_provider();
        provider.kx_groups = vec![aws_lc_rs::kx_group::X25519MLKEM768];
        provider.cipher_suites = vec![
            aws_lc_rs::cipher_suite::TLS13_AES_256_GCM_SHA384,
            aws_lc_rs::cipher_suite::TLS13_CHACHA20_POLY1305_SHA256,
        ];
        let provider = Arc::new(provider);
        let versions = &[&rustls::version::TLS13];
        let mut client = ClientConfig::builder_with_provider(provider.clone())
            .with_protocol_versions(versions)
            .map_err(|_| INVALID_KEY)?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(Ed25519))
            .with_client_cert_resolver(Arc::new(AlwaysResolvesClientRawPublicKeys::new(
                identity.clone(),
            )));
        client.enable_sni = false;
        client.resumption = Resumption::disabled();
        client.alpn_protocols = vec![PROTOCOL.to_vec()];
        let mut server = ServerConfig::builder_with_provider(provider)
            .with_protocol_versions(versions)
            .map_err(|_| INVALID_KEY)?
            .with_client_cert_verifier(Arc::new(Ed25519))
            .with_cert_resolver(Arc::new(AlwaysResolvesServerRawPublicKeys::new(identity)));
        server.send_tls13_tickets = 0;
        server.session_storage = Arc::new(NoServerSessionStorage {});
        server.alpn_protocols = client.alpn_protocols.clone();
        Ok(Self {
            key,
            server: TlsAcceptor::from(Arc::new(server)),
            client: TlsConnector::from(Arc::new(client)),
        })
    }
}

pub(super) fn remote_key(stream: &Channel) -> Result<PublicKey, AppError> {
    let (_, tls) = stream.get_ref();
    if tls.alpn_protocol() != Some(PROTOCOL) {
        return Err(INVALID_KEY);
    }
    let Some([key]) = tls.peer_certificates() else {
        return Err(INVALID_KEY);
    };
    public_key(key.as_ref()).map_err(|_| INVALID_KEY)
}
