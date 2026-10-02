//! Tracking provider abstraction.
//!
//! A tracker keeps a user's watch state in sync with an external service: the
//! watchlist, playback scrobbles, and watched history. All HTTP and token
//! storage live on the backend; the TV never sees a token. Every call is
//! best-effort: a failure is logged, never surfaced, and never blocks playback.
//!
//! [`Simkl`] is the first concrete provider. The [`TrackingProvider`] trait is
//! deliberately provider-agnostic so Trakt (or others) can be added later
//! without touching the HTTP surface.

pub mod anilist;
pub mod simkl;

pub use anilist::AnilistTracker;
pub use simkl::Simkl;

use async_trait::async_trait;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::Value;

use crate::db::Database;

/// A scrobble request, already reduced to a progress percentage.
#[derive(Debug, Clone)]
pub struct Scrobble {
    pub action: String,
    pub imdb_id: String,
    pub media_type: String,
    pub season: Option<i64>,
    pub episode: Option<i64>,
    pub progress: f64,
}

/// The identity needed to mutate a watchlist / watched state.
#[derive(Debug, Clone, Deserialize)]
pub struct WatchItem {
    pub imdb_id: String,
    pub media_type: String,
    pub title: String,
    #[serde(default)]
    pub year: Option<i64>,
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub episode: Option<i64>,
}

/// A pluggable watch-state provider (watchlist + scrobbles + watched history).
#[async_trait]
pub trait TrackingProvider: Send + Sync {
    /// Stable provider id (e.g. `simkl`); also the token-storage namespace.
    fn id(&self) -> &'static str;

    /// Human-readable provider name.
    fn label(&self) -> String {
        self.id().to_owned()
    }

    /// Whether the provider has the credentials it needs (e.g. a client id).
    fn configured(&self) -> bool;

    /// Connection status (`configured` / `connected` / `user`), token omitted.
    async fn status(&self, db: &Database) -> Value;

    /// Begin the device-code flow; returns the payload for the UI.
    async fn connect(&self, db: &Database) -> Result<Value, String>;

    /// Poll once; `Ok(true)` once the user has authorized.
    async fn poll(&self, db: &Database) -> Result<bool, String>;

    /// Forget stored credentials.
    async fn disconnect(&self, db: &Database);

    /// Send a scrobble (start / pause / stop).
    async fn scrobble(&self, db: &Database, scrobble: &Scrobble) -> Result<(), String>;

    /// The user's watchlist, normalized to `{ imdb_id, media_type, name, poster_url }`.
    async fn watchlist(&self, db: &Database, limit: usize) -> Result<Vec<Value>, String>;

    /// Add an item to the provider's watchlist.
    async fn add_to_watchlist(&self, db: &Database, item: &WatchItem) -> Result<(), String>;

    /// Remove an item from the provider's watchlist.
    async fn remove_from_watchlist(&self, db: &Database, item: &WatchItem) -> Result<(), String>;

    /// Push a watched / unwatched transition.
    async fn mark_watched(
        &self,
        db: &Database,
        item: &WatchItem,
        watched: bool,
    ) -> Result<(), String>;
}

/// The active tracker. Defaults to Simkl.
pub fn active(state: &crate::AppState) -> std::sync::Arc<dyn TrackingProvider> {
    std::sync::Arc::new(Simkl::new(
        state.http.clone(),
        state.config.simkl_client_id.clone(),
    ))
}

pub fn all_providers(state: &crate::AppState) -> Vec<std::sync::Arc<dyn TrackingProvider>> {
    vec![
        std::sync::Arc::new(Simkl::new(
            state.http.clone(),
            state.config.simkl_client_id.clone(),
        )),
        std::sync::Arc::new(AnilistTracker::new(
            state.http.clone(),
            state.config.anilist_client_id.clone(),
        )),
    ]
}

pub fn provider_for(state: &crate::AppState, media_type: &str, imdb_id: &str) -> std::sync::Arc<dyn TrackingProvider> {
    if media_type == "anime" || imdb_id.starts_with("mal-") || imdb_id.starts_with("mal:") {
        std::sync::Arc::new(AnilistTracker::new(
            state.http.clone(),
            state.config.anilist_client_id.clone(),
        ))
    } else {
        std::sync::Arc::new(Simkl::new(
            state.http.clone(),
            state.config.simkl_client_id.clone(),
        ))
    }
}

// ---------------------------------------------------------------------------
// Token / setting storage (shared by every provider)
// ---------------------------------------------------------------------------

fn token_key(id: &str) -> String {
    format!("{id}_access_token")
}

/// Read a provider's stored access token, if any.
pub async fn access_token(db: &Database, provider: &str) -> Option<String> {
    let conn = db.lock().await;
    get_setting_in(&conn, &token_key(provider)).unwrap_or(None)
}

/// Store an access token (used by tests to seed a connection).
pub async fn store_token(db: &Database, provider: &str, token: &str) {
    let conn = db.lock().await;
    let _ = set_setting_in(&conn, &token_key(provider), token);
}

pub(crate) fn set_setting_in(
    conn: &rusqlite::Connection,
    key: &str,
    value: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO provider_settings (key, value, updated_at) VALUES (?1, ?2, ?3) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        rusqlite::params![key, value, crate::db::now_ms()],
    )
    .map_err(|e| format!("store setting {key}: {e}"))?;
    Ok(())
}

pub(crate) fn get_setting_in(
    conn: &rusqlite::Connection,
    key: &str,
) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM provider_settings WHERE key = ?1",
        [key],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .map_err(|e| format!("read setting {key}: {e}"))
}
