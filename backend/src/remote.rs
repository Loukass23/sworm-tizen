//! Companion-remote relay.
//!
//! A small in-memory pub/sub that lets a phone drive the TV. The TV ("host")
//! opens a room and connects over `/api/remote?role=host&code=…`; the phone
//! joins with `/api/remote?role=client&code=…`. Host messages (playback
//! snapshots) fan out to every client; client messages (commands) are
//! forwarded to the host. Nothing is persisted — a room lives only while its
//! sockets are connected.
//!
//! The wire protocol mirrors Harbor's (`src/lib/remote/protocol.ts`): a `hello`,
//! periodic `snapshot`s from the host, and `cmd` messages from the phone.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tokio::sync::mpsc;
use tokio::sync::Mutex;

const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LEN: usize = 6;

type Sender = mpsc::UnboundedSender<String>;

#[derive(Default)]
struct Room {
    host: Option<Sender>,
    clients: HashMap<u64, Sender>,
    /// Last snapshot the host published, replayed to clients that join later so
    /// a phone connecting after boot still sees the current now-playing state.
    last_snapshot: Option<String>,
}

#[derive(Default)]
struct HubInner {
    rooms: HashMap<String, Room>,
}

/// Shared remote-command hub, cheap to clone via `AppState`.
#[derive(Clone, Default)]
pub struct RemoteHub {
    inner: Arc<Mutex<HubInner>>,
    seq: Arc<AtomicU64>,
}

impl RemoteHub {
    pub fn new() -> Self {
        Self::default()
    }

    /// Open a fresh room and return its six-character pairing code.
    pub async fn create_room(&self) -> String {
        let mut inner = self.inner.lock().await;
        loop {
            let code = self.next_code();
            if !inner.rooms.contains_key(&code) {
                inner.rooms.insert(code.clone(), Room::default());
                return code;
            }
        }
    }

    /// Attach the host socket for `code`, creating the room if needed. Any
    /// previous host is dropped (its writer channel closes).
    pub async fn register_host(&self, code: &str, sender: Sender) {
        let mut inner = self.inner.lock().await;
        let room = inner.rooms.entry(code.to_owned()).or_default();
        room.host = Some(sender);
    }

    /// Attach a client socket for `code`, creating the room if needed. Returns
    /// the client id used to unregister later.
    pub async fn register_client(&self, code: &str, sender: Sender) -> u64 {
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        let mut inner = self.inner.lock().await;
        let room = inner.rooms.entry(code.to_owned()).or_default();
        // Replay the most recent snapshot so a late-joining phone isn't left on
        // the "nothing playing" screen until the host's next state change.
        if let Some(snapshot) = &room.last_snapshot {
            let _ = sender.send(snapshot.clone());
        }
        room.clients.insert(id, sender);
        id
    }

    pub async fn unregister_host(&self, code: &str) {
        let mut inner = self.inner.lock().await;
        if let Some(room) = inner.rooms.get_mut(code) {
            room.host = None;
        }
        Self::reap(&mut inner, code);
    }

    pub async fn unregister_client(&self, code: &str, id: u64) {
        let mut inner = self.inner.lock().await;
        if let Some(room) = inner.rooms.get_mut(code) {
            room.clients.remove(&id);
        }
        Self::reap(&mut inner, code);
    }

    /// Route a message. From the host it fans out to clients (and is cached for
    /// late joiners); from a client it is forwarded to the host.
    pub async fn route(&self, code: &str, from_host: bool, text: &str) {
        let mut inner = self.inner.lock().await;
        let Some(room) = inner.rooms.get_mut(code) else {
            return;
        };
        if from_host {
            room.last_snapshot = Some(text.to_owned());
            for sender in room.clients.values() {
                let _ = sender.send(text.to_owned());
            }
        } else if let Some(host) = &room.host {
            let _ = host.send(text.to_owned());
        }
    }

    fn reap(inner: &mut HubInner, code: &str) {
        if let Some(room) = inner.rooms.get(code) {
            if room.host.is_none() && room.clients.is_empty() {
                inner.rooms.remove(code);
            }
        }
    }

    fn next_code(&self) -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let mut n = self.seq.fetch_add(1, Ordering::Relaxed) ^ nanos.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let mut out = String::with_capacity(CODE_LEN);
        for _ in 0..CODE_LEN {
            n = n
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            out.push(CODE_ALPHABET[(n >> 33) as usize % CODE_ALPHABET.len()] as char);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn rooms_get_unique_well_formed_codes() {
        let hub = RemoteHub::new();
        let a = hub.create_room().await;
        let b = hub.create_room().await;
        assert_ne!(a, b);
        for code in [&a, &b] {
            assert_eq!(code.len(), CODE_LEN);
            assert!(code.bytes().all(|byte| CODE_ALPHABET.contains(&byte)));
        }
    }

    #[tokio::test]
    async fn routes_host_snapshots_to_clients_and_commands_to_host() {
        let hub = RemoteHub::new();
        let code = hub.create_room().await;

        let (host_tx, mut host_rx) = mpsc::unbounded_channel();
        hub.register_host(&code, host_tx).await;

        let (client_tx, mut client_rx) = mpsc::unbounded_channel();
        let client_id = hub.register_client(&code, client_tx).await;

        hub.route(&code, true, "snapshot").await;
        assert_eq!(client_rx.recv().await.unwrap(), "snapshot");

        hub.route(&code, false, "command").await;
        assert_eq!(host_rx.recv().await.unwrap(), "command");

        // A room is reaped once both ends are gone.
        hub.unregister_client(&code, client_id).await;
        hub.unregister_host(&code).await;
        assert!(hub.inner.lock().await.rooms.is_empty());
    }

    #[tokio::test]
    async fn late_client_receives_cached_snapshot() {
        let hub = RemoteHub::new();
        let code = hub.create_room().await;

        let (host_tx, _host_rx) = mpsc::unbounded_channel();
        hub.register_host(&code, host_tx).await;

        // Host publishes a snapshot before any phone has joined.
        hub.route(&code, true, "snap-1").await;

        // A phone that joins afterwards still gets it immediately.
        let (client_tx, mut client_rx) = mpsc::unbounded_channel();
        hub.register_client(&code, client_tx).await;
        assert_eq!(client_rx.recv().await.unwrap(), "snap-1");
    }
}
