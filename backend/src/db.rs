use std::path::Path;
use std::sync::Arc;

use rusqlite::Connection;
use tokio::sync::Mutex;

use crate::error::{AppError, AppResult};

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS libraries (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('movie','series','anime')),
    path        TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS series (
    id          INTEGER PRIMARY KEY,
    library_id  INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    year        INTEGER,
    overview    TEXT,
    poster_path TEXT,
    added_at    INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    UNIQUE (library_id, title)
);

CREATE TABLE IF NOT EXISTS media_items (
    id              INTEGER PRIMARY KEY,
    library_id      INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('movie','episode')),
    title           TEXT NOT NULL,
    file_path       TEXT NOT NULL UNIQUE,
    relative_path   TEXT NOT NULL,
    mime_type       TEXT NOT NULL,
    size_bytes      INTEGER NOT NULL DEFAULT 0,
    duration_ms     INTEGER,
    width           INTEGER,
    height          INTEGER,
    resolution      TEXT,
    year            INTEGER,
    season_number   INTEGER,
    episode_number  INTEGER,
    series_id       INTEGER REFERENCES series(id) ON DELETE CASCADE,
    added_at        INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    modified_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_kind ON media_items(kind);
CREATE INDEX IF NOT EXISTS idx_media_library ON media_items(library_id);
CREATE INDEX IF NOT EXISTS idx_media_series ON media_items(series_id, season_number, episode_number);
CREATE INDEX IF NOT EXISTS idx_media_added ON media_items(added_at);
CREATE INDEX IF NOT EXISTS idx_media_updated ON media_items(updated_at);

CREATE TABLE IF NOT EXISTS playback_state (
    media_id    INTEGER PRIMARY KEY REFERENCES media_items(id) ON DELETE CASCADE,
    position_ms INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    completed   INTEGER NOT NULL DEFAULT 0,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS favorites (
    media_id    INTEGER PRIMARY KEY REFERENCES media_items(id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_settings (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

-- Client preferences synced across every device pointing at this server
-- (theme preset, key bindings, UI prefs). Non-sensitive: provider secrets live
-- in `provider_settings`.
CREATE TABLE IF NOT EXISTS app_settings (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS anime_cache (
    source      TEXT NOT NULL,
    external_id TEXT NOT NULL,
    title       TEXT NOT NULL,
    synopsis    TEXT,
    poster_url  TEXT,
    episodes    INTEGER,
    status      TEXT,
    year        INTEGER,
    cached_at   INTEGER NOT NULL,
    PRIMARY KEY (source, external_id)
);

-- Resolved artwork (poster/backdrop) keyed by a normalized title + year so the
-- same lookup is not repeated across every episode of a series, and so a failed
-- match is not retried on every scan.
CREATE TABLE IF NOT EXISTS artwork_cache (
    kind        TEXT NOT NULL,
    title_key   TEXT NOT NULL,
    year        INTEGER NOT NULL DEFAULT 0,
    poster_url  TEXT,
    backdrop_url TEXT,
    cached_at   INTEGER NOT NULL,
    PRIMARY KEY (kind, title_key, year)
);

-- Resolved playable stream URLs, keyed by the Stremio target id
-- (`tt…` / `tt…:S:E`). Debrid resolution is expensive (create torrent +
-- request download link), so a hit here avoids repeating it for every playback.
CREATE TABLE IF NOT EXISTS stream_cache (
    target_id   TEXT PRIMARY KEY,
    media_type  TEXT NOT NULL,
    url         TEXT NOT NULL,
    via         TEXT,
    quality     TEXT,
    name        TEXT,
    description TEXT,
    cached_at   INTEGER NOT NULL
);

-- Watch progress for *catalog* items (Cinemeta metas with no local
-- `media_items` row). Keyed by the Stremio target id (`tt…` / `tt…:S:E`) so the
-- same identity used for stream resolution keys resume state too.
CREATE TABLE IF NOT EXISTS catalog_progress (
    key           TEXT PRIMARY KEY,
    imdb_id       TEXT NOT NULL,
    media_type    TEXT NOT NULL,
    title         TEXT NOT NULL,
    poster_url    TEXT,
    backdrop_url  TEXT,
    year          INTEGER,
    season        INTEGER,
    episode       INTEGER,
    position_ms   INTEGER NOT NULL DEFAULT 0,
    duration_ms   INTEGER,
    completed     INTEGER NOT NULL DEFAULT 0,
    updated_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_progress_updated ON catalog_progress(updated_at);

-- Favorites for catalog items (same string identity as `catalog_progress`).
CREATE TABLE IF NOT EXISTS catalog_favorites (
    key          TEXT PRIMARY KEY,
    imdb_id      TEXT NOT NULL,
    media_type   TEXT NOT NULL,
    title        TEXT NOT NULL,
    poster_url   TEXT,
    backdrop_url TEXT,
    year         INTEGER,
    created_at   INTEGER NOT NULL
);

-- Title-level watched flag for catalog items. Distinct from `catalog_progress`
-- (which is per-episode resume state): a series is marked watched as a whole
-- title here, while episode progress continues to live in `catalog_progress`.
CREATE TABLE IF NOT EXISTS catalog_watched (
    key          TEXT PRIMARY KEY,
    imdb_id      TEXT NOT NULL,
    media_type   TEXT NOT NULL,
    title        TEXT NOT NULL,
    poster_url   TEXT,
    backdrop_url TEXT,
    year         INTEGER,
    watched      INTEGER NOT NULL DEFAULT 0,
    updated_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_watched_imdb ON catalog_watched(imdb_id, watched);

CREATE TABLE IF NOT EXISTS catalog_watchlist (
    key          TEXT PRIMARY KEY,
    imdb_id      TEXT NOT NULL,
    media_type   TEXT NOT NULL,
    title        TEXT NOT NULL,
    poster_url   TEXT,
    backdrop_url TEXT,
    year         INTEGER,
    created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_watchlist_imdb ON catalog_watchlist(imdb_id);

CREATE TABLE IF NOT EXISTS tmdb_id_map (
    source_id   TEXT PRIMARY KEY,
    target_id   TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media_id_map (
    source      TEXT NOT NULL,
    source_id   TEXT NOT NULL,
    target      TEXT NOT NULL,
    target_id   TEXT NOT NULL,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (source, source_id, target)
);

CREATE TABLE IF NOT EXISTS tmdb_cache (
    endpoint    TEXT NOT NULL,
    query_key   TEXT NOT NULL,
    payload     TEXT NOT NULL,
    cached_at   INTEGER NOT NULL,
    PRIMARY KEY (endpoint, query_key)
);

CREATE TABLE IF NOT EXISTS tvdb_episodes (
    tvdb_id     INTEGER NOT NULL,
    order_type  TEXT NOT NULL,
    payload     TEXT NOT NULL,
    cached_at   INTEGER NOT NULL,
    PRIMARY KEY (tvdb_id, order_type)
);
"#;

/// A single long-lived SQLite connection guarded by a tokio mutex.
///
/// A single writer in WAL mode is more than enough for a home media server and
/// avoids any connection-pooling complexity. Reads and writes are serialised,
/// which is fine because every operation is a short, indexed statement.
#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

impl Database {
    /// Open (or create) a file-backed database with WAL mode enabled.
    pub async fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| AppError::Internal(format!("create db dir: {e}")))?;
            }
        }
        let conn = Connection::open(path).map_err(|e| AppError::Internal(format!("open db: {e}")))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| AppError::Internal(format!("enable WAL: {e}")))?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(|e| AppError::Internal(format!("set synchronous: {e}")))?;
        Self::configure(conn).await
    }

    /// In-memory database for tests.
    pub async fn in_memory() -> AppResult<Self> {
        let conn =
            Connection::open_in_memory().map_err(|e| AppError::Internal(format!("open in-memory db: {e}")))?;
        Self::configure(conn).await
    }

    async fn configure(conn: Connection) -> AppResult<Self> {
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| AppError::Internal(format!("enable foreign keys: {e}")))?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        {
            let guard = db.conn.lock().await;
            guard
                .execute_batch(SCHEMA)
                .map_err(|e| AppError::Internal(format!("apply schema: {e}")))?;
            // Lightweight idempotent migrations: `CREATE TABLE IF NOT EXISTS`
            // cannot add columns to tables created by an older schema, so new
            // columns are added explicitly when missing.
            ensure_column(&guard, "media_items", "poster_url", "TEXT")?;
            ensure_column(&guard, "media_items", "backdrop_url", "TEXT")?;
            ensure_column(&guard, "series", "poster_url", "TEXT")?;
            ensure_column(&guard, "series", "backdrop_url", "TEXT")?;
            ensure_column(&guard, "stream_cache", "name", "TEXT")?;
            ensure_column(&guard, "stream_cache", "description", "TEXT")?;
        }
        Ok(db)
    }

    pub async fn lock(&self) -> tokio::sync::MutexGuard<'_, Connection> {
        self.conn.lock().await
    }
}

/// Current wall-clock time as Unix milliseconds.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Add a column only if the table does not already have it. Errors if the
/// column is missing and cannot be added.
fn ensure_column(conn: &Connection, table: &str, column: &str, decl: &str) -> AppResult<()> {
    let exists = {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .map_err(|e| AppError::Internal(format!("pragma {table}: {e}")))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| AppError::Internal(format!("pragma rows: {e}")))?;
        let mut found = false;
        while let Some(row) = rows
            .next()
            .map_err(|e| AppError::Internal(format!("pragma next: {e}")))?
        {
            let name: String = row
                .get(1)
                .map_err(|e| AppError::Internal(format!("pragma name: {e}")))?;
            if name.eq_ignore_ascii_case(column) {
                found = true;
                break;
            }
        }
        found
    };

    if !exists {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {decl}"),
            [],
        )
        .map_err(|e| AppError::Internal(format!("add column {table}.{column}: {e}")))?;
    }
    Ok(())
}
