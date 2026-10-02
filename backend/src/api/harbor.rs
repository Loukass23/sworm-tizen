//! Harbor backup import/export and detection endpoints.
//!
//! Compatible with Harbor's `.harbx` backup format. Imports settings,
//! provider API keys, Stremio addons, favorites, resume positions, watchlists,
//! and OAuth tokens.

use std::collections::BTreeMap;
use std::path::PathBuf;

use axum::extract::State;
use axum::Json;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::providers;
use crate::AppState;

#[derive(Debug, Deserialize)]
pub struct ImportInput {
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub raw_json: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum ImportPayload {
    Wrap(ImportInput),
    Direct(Value),
}

#[derive(Debug, Default, Serialize)]
pub struct ImportStats {
    pub settings: usize,
    pub addons: usize,
    pub favorites: usize,
    pub resume: usize,
    pub watchlist: usize,
    pub api_keys: usize,
    pub tracking_sessions: usize,
    pub metadata_cache: usize,
}

#[derive(Debug, Serialize)]
pub struct DetectedFile {
    pub name: String,
    pub size: u64,
    pub exported_at: Option<String>,
}

fn backup_search_dirs() -> Vec<PathBuf> {
    vec![
        PathBuf::from("harbor-backup"),
        PathBuf::from("../harbor-backup"),
        PathBuf::from("."),
    ]
}

/// `GET /api/v1/harbor/detect` — scan for `.harbx` files in harbor-backup/
pub async fn detect_backups(State(_state): State<AppState>) -> Json<Value> {
    let mut files: Vec<DetectedFile> = Vec::new();

    for dir in backup_search_dirs() {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|ext| ext.to_str()) == Some("harbx") {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if files.iter().any(|f| f.name == name) {
                        continue;
                    }
                    let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                    let exported_at = std::fs::read_to_string(&path)
                        .ok()
                        .and_then(|content| serde_json::from_str::<Value>(&content).ok())
                        .and_then(|val| val.get("exportedAt").and_then(|v| v.as_str()).map(|s| s.to_owned()));

                    files.push(DetectedFile {
                        name,
                        size,
                        exported_at,
                    });
                }
            }
        }
    }

    Json(json!({ "files": files }))
}

/// `POST /api/v1/harbor/import` — import settings, addons, favorites, and progress
pub async fn import_backup(
    State(state): State<AppState>,
    Json(payload): Json<ImportPayload>,
) -> AppResult<Json<Value>> {
    let envelope: Value = match payload {
        ImportPayload::Direct(val) if val.get("data").is_some() => val,
        ImportPayload::Wrap(input) => {
            let content = if let Some(raw) = input.raw_json.filter(|s| !s.trim().is_empty()) {
                raw
            } else {
                let mut target_path: Option<PathBuf> = None;
                if let Some(ref filename) = input.filename {
                    for dir in backup_search_dirs() {
                        let candidate = dir.join(filename);
                        if candidate.is_file() {
                            target_path = Some(candidate);
                            break;
                        }
                    }
                } else {
                    // Pick the newest .harbx file found
                    let mut newest: Option<(PathBuf, std::time::SystemTime)> = None;
                    for dir in backup_search_dirs() {
                        if let Ok(entries) = std::fs::read_dir(&dir) {
                            for entry in entries.flatten() {
                                let path = entry.path();
                                if path.extension().and_then(|ext| ext.to_str()) == Some("harbx") {
                                    let mtime = entry
                                        .metadata()
                                        .and_then(|m| m.modified())
                                        .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                                    if newest.as_ref().map(|(_, t)| mtime > *t).unwrap_or(true) {
                                        newest = Some((path, mtime));
                                    }
                                }
                            }
                        }
                    }
                    target_path = newest.map(|(p, _)| p);
                }

                let path = target_path.ok_or(AppError::NotFound)?;

                std::fs::read_to_string(&path)
                    .map_err(|e| AppError::Internal(format!("failed to read {}: {e}", path.display())))?
            };

            serde_json::from_str(&content)
                .map_err(|e| AppError::BadRequest(format!("invalid JSON in backup: {e}")))?
        }
        ImportPayload::Direct(val) => val,
    };

    let data = envelope
        .get("data")
        .and_then(|d| d.as_object())
        .ok_or_else(|| AppError::BadRequest("missing 'data' object in harbor backup".to_owned()))?;

    let stats = parse_and_apply_harbor_data(&state.db, data).await?;

    Ok(Json(json!({
        "success": true,
        "imported": stats
    })))
}

/// Helper that imports a parsed `data` map into the database.
pub async fn parse_and_apply_harbor_data(
    db: &Database,
    data: &serde_json::Map<String, Value>,
) -> AppResult<ImportStats> {
    let mut stats = ImportStats::default();
    let conn = db.lock().await;
    let now = crate::db::now_ms();

    let _ = conn.execute_batch("BEGIN TRANSACTION;");

    // 1. Process `harbor.settings`
    if let Some(raw) = data.get("harbor.settings").and_then(|v| v.as_str()) {
        if let Ok(settings_map) = serde_json::from_str::<serde_json::Map<String, Value>>(raw) {
            // API keys
            if let Some(tb_key) = settings_map.get("tbKey").and_then(|v| v.as_str()) {
                if !tb_key.trim().is_empty() {
                    let _ = set_setting_conn(&conn, providers::SETTING_TORBOX_API_KEY, tb_key.trim(), now);
                    stats.api_keys += 1;
                }
            }
            if let Some(tmdb_key) = settings_map.get("tmdbKey").and_then(|v| v.as_str()) {
                if !tmdb_key.trim().is_empty() {
                    let _ = set_setting_conn(&conn, "tmdb_api_key", tmdb_key.trim(), now);
                    stats.api_keys += 1;
                }
            }
            if let Some(tvdb_key) = settings_map.get("tvdbKey").and_then(|v| v.as_str()) {
                if !tvdb_key.trim().is_empty() {
                    let _ = set_setting_conn(&conn, "tvdb_api_key", tvdb_key.trim(), now);
                    stats.api_keys += 1;
                }
            }
            if let Some(fanart_key) = settings_map.get("fanartKey").and_then(|v| v.as_str()) {
                if !fanart_key.trim().is_empty() {
                    let _ = set_setting_conn(&conn, "fanart_api_key", fanart_key.trim(), now);
                    stats.api_keys += 1;
                }
            }
            if let Some(omdb_key) = settings_map.get("omdbKey").and_then(|v| v.as_str()) {
                if !omdb_key.trim().is_empty() {
                    let _ = set_setting_conn(&conn, "omdb_api_key", omdb_key.trim(), now);
                    stats.api_keys += 1;
                }
            }

            // Client UI / preference settings
            let setting_keys = [
                "preferredLanguages",
                "region",
                "posterScale",
                "posterRadius",
                "posterEffect",
                "playerTitleScale",
                "playerTitleSeriesFirst",
                "showImdbBadge",
                "showTmdbBadge",
                "showRtBadge",
                "showMalBadge",
                "showSimklBadge",
                "showDetailRatings",
                "cardBadgeLimit",
            ];
            for k in setting_keys {
                if let Some(val) = settings_map.get(k) {
                    let val_str = if val.is_string() {
                        val.as_str().unwrap().to_owned()
                    } else {
                        val.to_string()
                    };
                    let _ = set_app_setting_conn(&conn, k, &val_str, now);
                    stats.settings += 1;
                }
            }
        }
    }

    // 2. Process `harbor.tvsettings.v1.*`
    for (k, v) in data {
        if k.starts_with("harbor.tvsettings.v1") {
            if let Some(raw) = v.as_str() {
                if let Ok(tv_obj) = serde_json::from_str::<Value>(raw) {
                    // Theme ID
                    if let Some(theme_id) = tv_obj.get("theme").and_then(|t| t.get("id")).and_then(|s| s.as_str()) {
                        let _ = set_app_setting_conn(&conn, "theme", theme_id, now);
                        stats.settings += 1;
                    }
                    // Theme tokens JSON
                    if let Some(tokens) = tv_obj.get("theme").and_then(|t| t.get("tokens")) {
                        let _ = set_app_setting_conn(&conn, "theme_tokens", &tokens.to_string(), now);
                    }
                    // Subtitle layout prefs
                    if let Some(layout) = tv_obj.get("playerlayout").and_then(|p| p.as_object()) {
                        for (sub_k, sub_v) in layout {
                            let val_str = if sub_v.is_string() {
                                sub_v.as_str().unwrap().to_owned()
                            } else {
                                sub_v.to_string()
                            };
                            let _ = set_app_setting_conn(&conn, &format!("subtitle.{sub_k}"), &val_str, now);
                            stats.settings += 1;
                        }
                    }
                }
            }
        }
    }

    // 3. Process `harbor.installed-addons.*`
    for (k, v) in data {
        if k.starts_with("harbor.installed-addons") {
            if let Some(raw) = v.as_str() {
                if let Ok(addon_list) = serde_json::from_str::<Vec<Value>>(raw) {
                    let mut imported_urls = Vec::new();
                    for item in addon_list {
                        if let Some(transport_url) = item.get("transportUrl").and_then(|u| u.as_str()) {
                            let clean = transport_url
                                .trim()
                                .trim_end_matches("/manifest.json")
                                .trim_end_matches('/');
                            if !clean.is_empty() {
                                imported_urls.push(clean.to_owned());
                            }
                        }
                    }

                    if !imported_urls.is_empty() {
                        let current_raw = conn
                            .query_row(
                                "SELECT value FROM provider_settings WHERE key = ?1",
                                [providers::SETTING_STREMIO_ADDONS],
                                |r| r.get::<_, String>(0),
                            )
                            .unwrap_or_default();
                        let mut merged: Vec<String> = current_raw
                            .split('|')
                            .map(|s| s.trim().to_owned())
                            .filter(|s| !s.is_empty())
                            .collect();

                        for url in imported_urls {
                            if !merged.iter().any(|existing| existing == &url) {
                                merged.push(url);
                                stats.addons += 1;
                            }
                        }

                        let joined = merged.join("|");
                        let _ = set_setting_conn(&conn, providers::SETTING_STREMIO_ADDONS, &joined, now);
                    }
                }
            }
        }
    }

    // 4. Process `harbor.favorites.v1.*`
    for (k, v) in data {
        if k.starts_with("harbor.favorites.v1") {
            if let Some(raw) = v.as_str() {
                if let Ok(favs) = serde_json::from_str::<Vec<Value>>(raw) {
                    for item in favs {
                        if let Some(id) = item.get("id").and_then(|i| i.as_str()) {
                            let name = item.get("name").and_then(|n| n.as_str()).unwrap_or(id);
                            let media_type = item.get("type").and_then(|t| t.as_str()).unwrap_or("movie");
                            let poster = item.get("poster").and_then(|p| p.as_str());
                            let added_at = item.get("addedAt").and_then(|a| a.as_i64()).unwrap_or(now);

                            // Format key: if id is "mal:123" -> normalize to "mal-123", else use as is
                            let normalized_id = if id.starts_with("mal:") {
                                id.replace(':', "-")
                            } else {
                                id.to_owned()
                            };

                            let res = conn.execute(
                                "INSERT INTO catalog_favorites (key, imdb_id, media_type, title, poster_url, created_at) \
                                 VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
                                 ON CONFLICT(key) DO UPDATE SET title = excluded.title, poster_url = excluded.poster_url",
                                params![normalized_id, normalized_id, media_type, name, poster, added_at],
                            );
                            if res.is_ok() {
                                stats.favorites += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    // 5. Process `harbor.resume`
    if let Some(raw) = data.get("harbor.resume").and_then(|v| v.as_str()) {
        if let Ok(resume_map) = serde_json::from_str::<serde_json::Map<String, Value>>(raw) {
            for (key, val) in resume_map {
                let ms = val.get("ms").and_then(|m| m.as_i64()).unwrap_or(0);
                if ms <= 0 {
                    continue;
                }
                let pct = val.get("pct").and_then(|p| p.as_f64()).unwrap_or(0.0);
                let duration_ms = if pct > 0.01 {
                    Some((ms as f64 / pct) as i64)
                } else {
                    None
                };
                let completed = pct >= 0.90;
                let updated_at = val.get("t").and_then(|t| t.as_i64()).unwrap_or(now);

                // Parse key: e.g. "tt1865718|s1e1" or "tt9358084"
                let (target_key, imdb_id, media_type, season, episode) = if let Some((id, se)) = key.split_once('|') {
                    // Extract s1e1 -> season 1, episode 1
                    let (s, e) = parse_season_episode(se);
                    (format!("{id}:{s}:{e}"), id.to_owned(), "series", Some(s), Some(e))
                } else {
                    (key.clone(), key.clone(), "movie", None, None)
                };

                let res = conn.execute(
                    "INSERT INTO catalog_progress \
                     (key, imdb_id, media_type, title, position_ms, duration_ms, completed, season, episode, updated_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) \
                     ON CONFLICT(key) DO UPDATE SET position_ms = excluded.position_ms, duration_ms = excluded.duration_ms, \
                     completed = excluded.completed, updated_at = excluded.updated_at",
                    params![target_key, imdb_id, media_type, target_key, ms, duration_ms, completed as i64, season, episode, updated_at],
                );
                if res.is_ok() {
                    stats.resume += 1;
                }
            }
        }
    }

    // 6. Process `harbor.watchlist.v1.*`
    for (k, v) in data {
        if k.starts_with("harbor.watchlist.v1") {
            if let Some(raw) = v.as_str() {
                if let Ok(list) = serde_json::from_str::<Vec<Value>>(raw) {
                    for item in list {
                        let id = item.get("id").and_then(|i| i.as_str()).unwrap_or_default();
                        let imdb_id = item.get("imdbId").and_then(|i| i.as_str()).unwrap_or(id);
                        if imdb_id.is_empty() {
                            continue;
                        }
                        let name = item.get("name").and_then(|n| n.as_str()).unwrap_or(imdb_id);
                        let media_type = item.get("type").and_then(|t| t.as_str()).unwrap_or("movie");
                        let poster = item.get("poster").and_then(|p| p.as_str());
                        let added_at = item.get("addedAt").and_then(|a| a.as_i64()).unwrap_or(now);

                        let res = conn.execute(
                            "INSERT INTO catalog_watchlist (key, imdb_id, media_type, title, poster_url, created_at) \
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
                             ON CONFLICT(key) DO UPDATE SET title = excluded.title, poster_url = excluded.poster_url",
                            params![imdb_id, imdb_id, media_type, name, poster, added_at],
                        );
                        if res.is_ok() {
                            stats.watchlist += 1;
                        }
                    }
                }
            }
        }
    }

    // 7. Process OAuth sessions & tokens
    for (k, v) in data {
        if k.starts_with("harbor.anilist.session.v1") {
            if let Some(raw) = v.as_str() {
                if let Ok(sess) = serde_json::from_str::<Value>(raw) {
                    if let Some(token) = sess.get("accessToken").and_then(|t| t.as_str()) {
                        let _ = set_setting_conn(&conn, "anilist_access_token", token, now);
                        stats.tracking_sessions += 1;
                    }
                }
            }
        } else if k.starts_with("harbor.mal.session.v1") {
            if let Some(raw) = v.as_str() {
                if let Ok(sess) = serde_json::from_str::<Value>(raw) {
                    if let Some(token) = sess.get("accessToken").and_then(|t| t.as_str()) {
                        let _ = set_setting_conn(&conn, "mal_access_token", token, now);
                        stats.tracking_sessions += 1;
                    }
                }
            }
        } else if k == "harbor.tvdb.token.v1" {
            if let Some(raw) = v.as_str() {
                if let Ok(obj) = serde_json::from_str::<Value>(raw) {
                    if let Some(token) = obj.get("token").and_then(|t| t.as_str()) {
                        let _ = set_setting_conn(&conn, "tvdb_jwt_token", token, now);
                        stats.tracking_sessions += 1;
                    }
                }
            }
        }
    }

    // 8. Process ID mapping caches (`harbor.tmdb.find.v1`, `harbor.tmdb.imdb.v1`)
    if let Some(raw) = data.get("harbor.tmdb.find.v1").and_then(|v| v.as_str()) {
        if let Ok(map) = serde_json::from_str::<BTreeMap<String, String>>(raw) {
            for (source, target) in map {
                let _ = conn.execute(
                    "INSERT INTO tmdb_id_map (source_id, target_id, updated_at) VALUES (?1, ?2, ?3) \
                     ON CONFLICT(source_id) DO UPDATE SET target_id = excluded.target_id, updated_at = excluded.updated_at",
                    params![source, target, now],
                );
                stats.metadata_cache += 1;
            }
        }
    }
    if let Some(raw) = data.get("harbor.tmdb.imdb.v1").and_then(|v| v.as_str()) {
        if let Ok(map) = serde_json::from_str::<BTreeMap<String, String>>(raw) {
            for (source, target) in map {
                let _ = conn.execute(
                    "INSERT INTO tmdb_id_map (source_id, target_id, updated_at) VALUES (?1, ?2, ?3) \
                     ON CONFLICT(source_id) DO UPDATE SET target_id = excluded.target_id, updated_at = excluded.updated_at",
                    params![source, target, now],
                );
                stats.metadata_cache += 1;
            }
        }
    }

    // 9. Process recent searches and player prefs
    if let Some(raw) = data.get("harbor.search.recent").and_then(|v| v.as_str()) {
        let _ = set_app_setting_conn(&conn, "search.recent", raw, now);
    }
    if let Some(raw) = data.get("harbor.player.prefs.v1").and_then(|v| v.as_str()) {
        let _ = set_app_setting_conn(&conn, "player.prefs", raw, now);
    }
    let _ = conn.execute_batch("COMMIT;");

    Ok(stats)
}

/// `GET /api/v1/harbor/export` — export current settings as a `.harbx` envelope
pub async fn export_backup(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let conn = state.db.lock().await;

    let mut data = serde_json::Map::new();

    // 1. App settings
    let mut app_settings = serde_json::Map::new();
    let mut stmt = conn
        .prepare("SELECT key, value FROM app_settings")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| AppError::Internal(e.to_string()))?;
    for row in rows.flatten() {
        app_settings.insert(row.0, Value::String(row.1));
    }
    data.insert(
        "harbor.settings".to_owned(),
        Value::String(serde_json::to_string(&app_settings).unwrap_or_default()),
    );

    // 2. Favorites
    let mut favs = Vec::new();
    let mut fav_stmt = conn
        .prepare("SELECT key, imdb_id, media_type, title, poster_url, created_at FROM catalog_favorites")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let fav_rows = fav_stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(1)?,
                "type": r.get::<_, String>(2)?,
                "name": r.get::<_, String>(3)?,
                "poster": r.get::<_, Option<String>>(4)?,
                "addedAt": r.get::<_, i64>(5)?,
            }))
        })
        .map_err(|e| AppError::Internal(e.to_string()))?;
    for row in fav_rows.flatten() {
        favs.push(row);
    }
    data.insert(
        "harbor.favorites.v1.default".to_owned(),
        Value::String(serde_json::to_string(&favs).unwrap_or_default()),
    );

    // 3. Resume
    let mut resume = serde_json::Map::new();
    let mut res_stmt = conn
        .prepare("SELECT key, imdb_id, position_ms, duration_ms, season, episode, updated_at FROM catalog_progress")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let res_rows = res_stmt
        .query_map([], |r| {
            let key: String = r.get(0)?;
            let ms: i64 = r.get(2)?;
            let duration: Option<i64> = r.get(3)?;
            let s: Option<i64> = r.get(4)?;
            let e: Option<i64> = r.get(5)?;
            let t: i64 = r.get(6)?;

            let harbor_key = if let (Some(s_num), Some(e_num)) = (s, e) {
                let id = key.split(':').next().unwrap_or(&key);
                format!("{id}|s{s_num}e{e_num}")
            } else {
                key
            };

            let pct = duration
                .filter(|d| *d > 0)
                .map(|d| ms as f64 / d as f64)
                .unwrap_or(0.0);

            Ok((
                harbor_key,
                json!({
                    "ms": ms,
                    "pct": pct,
                    "t": t,
                }),
            ))
        })
        .map_err(|e| AppError::Internal(e.to_string()))?;
    for row in res_rows.flatten() {
        resume.insert(row.0, row.1);
    }
    data.insert(
        "harbor.resume".to_owned(),
        Value::String(serde_json::to_string(&resume).unwrap_or_default()),
    );

    let export = json!({
        "format": "harbor-backup",
        "version": 1,
        "app": "0.1.0",
        "exportedAt": chrono_export_now(),
        "data": data,
    });

    Ok(Json(export))
}

fn set_setting_conn(conn: &rusqlite::Connection, key: &str, value: &str, now: i64) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO provider_settings (key, value, updated_at) VALUES (?1, ?2, ?3) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now],
    )?;
    Ok(())
}

fn set_app_setting_conn(conn: &rusqlite::Connection, key: &str, value: &str, now: i64) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now],
    )?;
    Ok(())
}

fn parse_season_episode(se: &str) -> (i64, i64) {
    let lower = se.to_ascii_lowercase();
    let mut s = 1i64;
    let mut e = 1i64;
    if let Some(s_idx) = lower.find('s') {
        if let Some(e_idx) = lower.find('e') {
            if s_idx < e_idx {
                s = lower[s_idx + 1..e_idx].parse().unwrap_or(1);
                e = lower[e_idx + 1..].parse().unwrap_or(1);
            }
        }
    }
    (s, e)
}

fn chrono_export_now() -> String {
    let d = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}.{:03}Z", d.as_secs(), d.subsec_millis())
}
