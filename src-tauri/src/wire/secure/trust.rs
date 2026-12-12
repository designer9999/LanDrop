//! Trust on first use. Each device UUID is bound to its first authenticated
//! Ed25519 key. No discovery path may read or alter these bindings.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::tls::PublicKey;
use crate::error::AppError;
use crate::platform::paths::write_atomic;

const STORAGE: AppError = AppError::Security(
    "Couldn't load or save device keys. Check app storage permissions. Transfers are blocked.",
);
pub(super) const CHANGED: AppError = AppError::Security(
    "This device's encryption key changed. Transfer blocked. Check that you're connecting to the right device.",
);
const MAX_DEVICES: usize = 4096;

#[derive(Serialize, Deserialize, Clone)]
struct Pin {
    key: PublicKey,
    #[serde(skip)]
    revoked: CancellationToken,
}

#[derive(Serialize, Deserialize)]
struct Store {
    owner: Uuid,
    local_key: PublicKey,
    devices: BTreeMap<Uuid, Pin>,
}

pub(super) struct Pins {
    path: PathBuf,
    store: Mutex<Store>,
}

impl Pins {
    pub(super) fn load(
        path: PathBuf,
        owner: Uuid,
        local_key: PublicKey,
        created: bool,
    ) -> Result<Arc<Self>, AppError> {
        let store = if created {
            let store = Store {
                owner,
                local_key,
                devices: BTreeMap::new(),
            };
            store.save(&path)?;
            store
        } else {
            let bytes = std::fs::read(&path).map_err(|_| STORAGE)?;
            serde_json::from_slice::<Store>(&bytes).map_err(|_| STORAGE)?
        };
        if store.owner != owner || store.local_key != local_key {
            return Err(STORAGE);
        }
        Ok(Arc::new(Self {
            path,
            store: Mutex::new(store),
        }))
    }

    pub(super) fn check(
        &self,
        id: Uuid,
        key: PublicKey,
    ) -> Result<Option<CancellationToken>, AppError> {
        let store = self.store.lock().map_err(|_| STORAGE)?;
        store.check(id, key)
    }

    pub(super) async fn remember(
        self: &Arc<Self>,
        id: Uuid,
        key: PublicKey,
    ) -> Result<CancellationToken, AppError> {
        let pins = self.clone();
        tokio::task::spawn_blocking(move || {
            let mut store = pins.store.lock().map_err(|_| STORAGE)?;
            // Repeat inside the same lock as the commit. Two simultaneous
            // first transfers cannot overwrite one another's key.
            if let Some(lease) = store.check(id, key)? {
                return Ok(lease);
            }
            if store.devices.len() >= MAX_DEVICES {
                return Err(STORAGE);
            }
            let revoked = CancellationToken::new();
            let mut devices = store.devices.clone();
            devices.insert(
                id,
                Pin {
                    key,
                    revoked: revoked.clone(),
                },
            );
            let updated = Store { devices, ..*store };
            updated.save(&pins.path)?;
            *store = updated;
            Ok(revoked)
        })
        .await?
    }

    pub(super) async fn forget(self: &Arc<Self>, id: Uuid) -> Result<(), AppError> {
        let pins = self.clone();
        tokio::task::spawn_blocking(move || {
            let mut store = pins.store.lock().map_err(|_| STORAGE)?;
            let mut devices = store.devices.clone();
            let Some(previous) = devices.remove(&id) else {
                return Ok(());
            };
            let updated = Store { devices, ..*store };
            updated.save(&pins.path)?;
            previous.revoked.cancel();
            *store = updated;
            Ok(())
        })
        .await?
    }
}

impl Store {
    fn check(&self, id: Uuid, key: PublicKey) -> Result<Option<CancellationToken>, AppError> {
        if id == self.owner || key == self.local_key || id.is_nil() {
            return Err(CHANGED);
        }
        match self.devices.get(&id) {
            Some(pin) if pin.key == key => Ok(Some(pin.revoked.clone())),
            Some(_) => Err(CHANGED),
            // A second name for a known key must not bypass the UUID binding.
            None if self.devices.values().any(|pin| pin.key == key) => Err(CHANGED),
            None => Ok(None),
        }
    }

    fn save(&self, path: &std::path::Path) -> Result<(), AppError> {
        write_atomic(path, &serde_json::to_vec(self).map_err(|_| STORAGE)?).map_err(|_| STORAGE)
    }
}
