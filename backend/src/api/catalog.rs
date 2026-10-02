//! Cinemeta-backed discovery: dashboard catalog rows, free-text search, meta
//! detail (with series episodes) and stream resolution for catalog items.
//!
//! Catalog items are *remote* metas — they have an IMDb id but no local
//! `media_items` row. Playback therefore resolves straight through the provider
//! pipeline (`resolve_stream_url`) using the known IMDb id, with no title
//! lookup step.

use std::collections::HashSet;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::Json;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::providers::{self, ReqwestTransport, StremioAddon};
use crate::AppState;

/// Curated Cinemeta catalog rows for the dashboard. `(media_type, catalog_id, title)`.
/// These ids are stable in the Cinemeta manifest (see `probe` note in tests).
const CATALOG_ROWS: &[(&str, &str, &str)] = &[
    ("movie", "top", "Popular Movies"),
    ("movie", "year", "New Movies"),
    ("movie", "imdbRating", "Featured Movies"),
    ("series", "top", "Popular Series"),
    ("series", "year", "New Series"),
    ("series", "imdbRating", "Featured Series"),
];

/// Build a Stremio addon client pointed at the default metadata (Cinemeta)
/// addon. Dashboard catalogs and search are Cinemeta-driven; the configured
/// stream addons (Torrentio) are stream-only and answer no `catalog`/`meta`.
fn meta_addon(state: &AppState) -> StremioAddon {
    let transport = Arc::new(ReqwestTransport::new(state.http.clone()));
    StremioAddon::new(providers::DEFAULT_META_ADDON, transport)
}

/// How long to wait for an addon manifest before falling back to the curated
/// rows, so a slow/unreachable addon can never stall the dashboard.
const ADDON_MANIFEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// `GET /api/v1/catalogs` — the dashboard shelf definitions.
///
/// Begins with the curated Cinemeta rows, then appends the catalogs each
/// configured addon declares in its manifest (deduplicated by `type` + `id`).
/// Unreachable or slow addons are skipped, so the curated rows always survive.
pub async fn list(State(state): State<AppState>) -> Json<Value> {
    let settings = providers::load_settings(&state.db).await;

    let mut catalogs: Vec<Value> = CATALOG_ROWS
        .iter()
        .map(|(media_type, id, name)| {
            json!({ "media_type": media_type, "id": id, "name": name, "source": "cinemeta" })
        })
        .collect();

    if !settings.stremio_addons.is_empty() {
        let transport = Arc::new(ReqwestTransport::new(state.http.clone()));
        for base in &settings.stremio_addons {
            let addon = StremioAddon::new(base.clone(), transport.clone());
            let Ok(Ok(resources)) =
                tokio::time::timeout(ADDON_MANIFEST_TIMEOUT, addon.catalogs()).await
            else {
                continue;
            };
            for resource in resources {
                let duplicate = catalogs.iter().any(|existing| {
                    existing["media_type"].as_str() == Some(resource.media_type.as_str())
                        && existing["id"].as_str() == Some(resource.id.as_str())
                });
                if duplicate {
                    continue;
                }
                catalogs.push(json!({
                    "media_type": resource.media_type,
                    "id": resource.id,
                    "name": resource.name,
                    "source": addon.name(),
                }));
            }
        }
    }

    Json(json!({ "catalogs": catalogs }))
}

#[derive(Deserialize)]
pub struct CatalogPath {
    media_type: String,
    id: String,
}

/// `GET /api/v1/catalog/{media_type}/{id}` — one catalog row's items.
pub async fn catalog(
    State(state): State<AppState>,
    Path(CatalogPath { media_type, id }): Path<CatalogPath>,
) -> AppResult<Json<Value>> {
    let metas = fetch_catalog(&state, &media_type, &id).await?;
    let mut items: Vec<Value> = metas.iter().map(catalog_item).collect();
    enrich_flags(&state, &metas, &mut items).await;
    Ok(Json(json!({ "items": items })))
}

/// Fetch a catalog's items. Cinemeta owns the curated dashboard rows and is
/// consulted first for those; any other id is an addon-declared catalog and is
/// asked of the configured addons first. Cinemeta is only consulted for ids it
/// actually declares, because it answers *any* id with its default list — which
/// would otherwise shadow every addon catalog. Returns an empty list when
/// nothing answers.
async fn fetch_catalog(
    state: &AppState,
    media_type: &str,
    id: &str,
) -> AppResult<Vec<providers::stremio::Meta>> {
    let transport = Arc::new(ReqwestTransport::new(state.http.clone()));

    if cinemeta_owns(media_type, id) {
        let primary = StremioAddon::new(providers::DEFAULT_META_ADDON, transport.clone());
        if let Ok(metas) = primary.catalog(media_type, id).await
            && !metas.is_empty()
        {
            return Ok(metas);
        }
    }

    let settings = providers::load_settings(&state.db).await;
    for base in &settings.stremio_addons {
        let addon = StremioAddon::new(base.clone(), transport.clone());
        if let Ok(metas) = addon.catalog(media_type, id).await
            && !metas.is_empty()
        {
            return Ok(metas);
        }
    }

    Ok(Vec::new())
}

/// Whether Cinemeta declares this catalog id (the curated dashboard rows).
fn cinemeta_owns(media_type: &str, id: &str) -> bool {
    CATALOG_ROWS
        .iter()
        .any(|(kind, row_id, _)| *kind == media_type && *row_id == id)
}

/// `GET /api/v1/catalog/{media_type}/{id}/meta` — full meta (+ episodes).
pub async fn detail(
    State(state): State<AppState>,
    Path(CatalogPath { media_type, id }): Path<CatalogPath>,
) -> AppResult<Json<Value>> {
    let addon = meta_addon(&state);
    let meta = addon
        .meta(&media_type, &id)
        .await
        .map_err(super::streams::map_provider_error)?;

    let mut detail = meta_detail(&meta);
    let (watched, favorite) = {
        let conn = state.db.lock().await;
        (
            ids_set(&conn, "catalog_watched", "AND watched = 1", std::slice::from_ref(&meta.id))
                .contains(&meta.id),
            ids_set(&conn, "catalog_favorites", "", std::slice::from_ref(&meta.id))
                .contains(&meta.id),
        )
    };
    detail["watched"] = json!(watched);
    detail["favorite"] = json!(favorite);

    // Enrich with TMDB if configured
    if let Some(tmdb) = providers::tmdb::get_tmdb_client(&state).await {
        if let Some((kind, tmdb_id)) = tmdb.find_by_imdb(&meta.id).await {
            let tmdb_data = if kind == "tv" || media_type == "series" {
                tmdb.tv_detail(tmdb_id).await
            } else {
                tmdb.movie_detail(tmdb_id).await
            };

            if let Some(tmdb_val) = tmdb_data {
                if let Some(vote) = tmdb_val.get("vote_average").and_then(|v| v.as_f64()) {
                    if vote > 0.0 {
                        detail["tmdb_rating"] = json!(vote);
                    }
                }
                if let Some(cast_arr) = tmdb_val
                    .get("credits")
                    .and_then(|c| c.get("cast"))
                    .and_then(|a| a.as_array())
                {
                    let rich_cast: Vec<Value> = cast_arr
                        .iter()
                        .take(12)
                        .map(|m| {
                            json!({
                                "id": m.get("id").and_then(|i| i.as_u64()),
                                "name": m.get("name").and_then(|n| n.as_str()).unwrap_or_default(),
                                "character": m.get("character").and_then(|c| c.as_str()).unwrap_or_default(),
                                "profile_url": m.get("profile_path").and_then(|p| p.as_str()).map(|p| format!("https://image.tmdb.org/t/p/w185{p}")),
                            })
                        })
                        .collect();
                    if !rich_cast.is_empty() {
                        detail["rich_cast"] = json!(rich_cast);
                    }
                }
            }
        }
    }

    // Enrich series with TVDB if configured
    if media_type == "series" {
        if let Some(tvdb) = providers::tvdb::get_tvdb_client(&state).await {
            if let Some(tvdb_id) = tvdb.search_series(&meta.name).await {
                if let Some(tvdb_eps) = tvdb.episodes_aired(tvdb_id).await {
                    detail["tvdb_episodes"] = json!(tvdb_eps);
                }
            }
        }
    }

    Ok(Json(detail))
}

pub(crate) async fn fetch_meta(
    state: &AppState,
    media_type: &str,
    id: &str,
) -> AppResult<providers::stremio::Meta> {
    let addon = meta_addon(state);
    addon
        .meta(media_type, id)
        .await
        .map_err(super::streams::map_provider_error)
}

/// Shape a full [`providers::stremio::Meta`] into the client's detail payload.
pub(crate) fn meta_detail(meta: &providers::stremio::Meta) -> Value {
    let episodes: Vec<Value> = meta
        .videos
        .iter()
        .map(|video| {
            json!({
                "id": video.id,
                "title": video.title,
                "season": video.season,
                "episode": video.episode,
                "thumbnail": video.thumbnail,
                "overview": video.overview,
            })
        })
        .collect();

    json!({
        "imdb_id": meta.id,
        "media_type": meta.meta_type,
        "name": meta.name,
        "year": meta.year,
        "poster_url": meta.poster,
        "backdrop_url": meta.background,
        "description": meta.description,
        "rating": meta.imdb_rating,
        "genres": meta.genres,
        "cast": meta.cast,
        "runtime": meta.runtime,
        "episodes": episodes,
    })
}

#[derive(Deserialize)]
pub struct SearchQuery {
    q: Option<String>,
}

/// `GET /api/v1/catalog/search?q=` — free-text search over movie + series.
pub async fn search(
    State(state): State<AppState>,
    Query(query): Query<SearchQuery>,
) -> AppResult<Json<Value>> {
    let term = query.q.unwrap_or_default();
    let term = term.trim();
    if term.is_empty() {
        return Ok(Json(json!({ "items": [] })));
    }

    let addon = meta_addon(&state);
    let mut metas: Vec<providers::stremio::Meta> = Vec::new();
    // Per-item de-duplication: Cinemeta sometimes returns the same id under both
    // `movie` and `series` search catalogs for ambiguous titles.
    let mut seen: Vec<String> = Vec::new();

    for media_type in ["movie", "series"] {
        let Ok(catalog_id) = addon.search_catalog(media_type).await else {
            continue;
        };
        let Ok(found) = addon.search_meta(media_type, &catalog_id, term).await else {
            continue;
        };
        for meta in found {
            if seen.iter().any(|id| id == &meta.id) {
                continue;
            }
            seen.push(meta.id.clone());
            metas.push(meta);
        }
    }

    // Promote exact / prefix title matches above Cinemeta's popularity order, so
    // searching a series name surfaces the series rather than a related movie.
    metas.sort_by_key(|meta| std::cmp::Reverse(title_relevance(&meta.name, term)));
    let mut items: Vec<Value> = metas.iter().map(catalog_item).collect();
    enrich_flags(&state, &metas, &mut items).await;

    Ok(Json(json!({ "items": items })))
}

/// Higher is a better match: exact title > prefix > substring > unrelated.
fn title_relevance(name: &str, query: &str) -> u32 {
    let name = name.to_lowercase();
    let query = query.to_lowercase();
    if name == query {
        300
    } else if name.starts_with(&query) {
        200
    } else if name.contains(&query) {
        100
    } else {
        0
    }
}

#[derive(Deserialize)]
pub struct ResolveRequest {
    pub imdb_id: String,
    pub media_type: String,
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub episode: Option<i64>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub year: Option<i64>,
}

/// `POST /api/v1/catalog/stream` — resolve a catalog item to a playable URL.
pub async fn stream(
    State(state): State<AppState>,
    Json(request): Json<ResolveRequest>,
) -> AppResult<Json<Value>> {
    let target = super::streams::StreamTarget {
        title: request
            .title
            .clone()
            .unwrap_or_else(|| request.imdb_id.clone()),
        year: request.year,
        media_type: request.media_type.clone(),
        season: request.season,
        episode: request.episode,
        imdb_id: Some(request.imdb_id.clone()),
    };

    match super::streams::resolve_stream_url(&state, &target).await {
        Some(resolved) => {
            let meta = super::media::stream_meta(&resolved);
            let key = providers::build_target_id(
                &request.imdb_id,
                &request.media_type,
                request.season,
                request.episode,
            );
            let resume = catalog_resume(&state, &key).await;
            Ok(Json(json!({
                "stream_url": resolved.url,
                "stream": meta,
                "resume": resume,
            })))
        }
        None => Err(AppError::BadGateway(
            "no playable stream found for this title".to_owned(),
        )),
    }
}

/// `POST /api/v1/catalog/progress` — persist watch progress for a catalog item.
#[derive(Deserialize)]
pub struct ProgressRequest {
    pub imdb_id: String,
    pub media_type: String,
    pub title: String,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub backdrop_url: Option<String>,
    #[serde(default)]
    pub year: Option<i64>,
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub episode: Option<i64>,
    pub position_ms: i64,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    #[serde(default)]
    pub completed: Option<bool>,
}

pub async fn progress(
    State(state): State<AppState>,
    Json(input): Json<ProgressRequest>,
) -> AppResult<Json<Value>> {
    let completed = input.completed.unwrap_or(false);
    let key = providers::build_target_id(
        &input.imdb_id,
        &input.media_type,
        input.season,
        input.episode,
    );

    let conn = state.db.lock().await;
    conn.execute(
        "INSERT INTO catalog_progress \
            (key, imdb_id, media_type, title, poster_url, backdrop_url, year, season, episode, \
             position_ms, duration_ms, completed, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13) \
         ON CONFLICT(key) DO UPDATE SET \
            position_ms = excluded.position_ms, \
            duration_ms = excluded.duration_ms, \
            completed = excluded.completed, \
            title = excluded.title, \
            poster_url = COALESCE(excluded.poster_url, catalog_progress.poster_url), \
            backdrop_url = COALESCE(excluded.backdrop_url, catalog_progress.backdrop_url), \
            year = COALESCE(excluded.year, catalog_progress.year), \
            updated_at = excluded.updated_at",
        rusqlite::params![
            key,
            input.imdb_id,
            input.media_type,
            input.title,
            input.poster_url,
            input.backdrop_url,
            input.year,
            input.season,
            input.episode,
            input.position_ms,
            input.duration_ms,
            completed as i64,
            crate::db::now_ms(),
        ],
    )?;

    Ok(Json(json!({
        "key": key,
        "position_ms": input.position_ms,
        "duration_ms": input.duration_ms,
        "completed": completed,
    })))
}

/// `GET /api/v1/catalog/continue?limit=` — items with in-progress playback.
#[derive(Deserialize)]
pub struct ContinueQuery {
    limit: Option<u32>,
}

pub async fn continue_watching(
    State(state): State<AppState>,
    Query(query): Query<ContinueQuery>,
) -> AppResult<Json<Value>> {
    let limit = query.limit.unwrap_or(20).clamp(1, 50) as i64;
    let conn = state.db.lock().await;

    let mut stmt = conn.prepare(
        "SELECT key, imdb_id, media_type, title, poster_url, backdrop_url, year, season, episode, \
                position_ms, duration_ms, completed \
         FROM catalog_progress \
         WHERE position_ms > 0 AND completed = 0 \
         ORDER BY updated_at DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |r| {
        Ok(json!({
            "key": r.get::<_, String>(0)?,
            "imdb_id": r.get::<_, String>(1)?,
            "media_type": r.get::<_, String>(2)?,
            "name": r.get::<_, String>(3)?,
            "poster_url": r.get::<_, Option<String>>(4)?,
            "backdrop_url": r.get::<_, Option<String>>(5)?,
            "year": r.get::<_, Option<i64>>(6)?,
            "season": r.get::<_, Option<i64>>(7)?,
            "episode": r.get::<_, Option<i64>>(8)?,
            "progress": {
                "position_ms": r.get::<_, i64>(9)?,
                "duration_ms": r.get::<_, Option<i64>>(10)?,
                "completed": r.get::<_, i64>(11)? != 0,
            },
        }))
    })?;

    let mut items: Vec<Value> = rows.collect::<Result<Vec<_>, _>>()?;
    // Continue-watching items are in-progress (never watched); a favorite flag
    // lets the card render its heart without a second lookup.
    let ids: Vec<String> = items
        .iter()
        .filter_map(|i| i.get("imdb_id").and_then(|v| v.as_str()).map(str::to_owned))
        .collect();
    let favorites = ids_set(&conn, "catalog_favorites", "", &ids);
    for item in items.iter_mut() {
        let Some(id) = item
            .get("imdb_id")
            .and_then(|v| v.as_str())
            .map(str::to_owned)
        else {
            continue;
        };
        item["favorite"] = json!(favorites.contains(&id));
        item["watched"] = json!(false);
    }

    Ok(Json(json!({ "items": items })))
}

/// `POST /api/v1/catalog/favorite` — toggle a catalog item's favorite flag.
#[derive(Deserialize)]
pub struct FavoriteRequest {
    pub imdb_id: String,
    pub media_type: String,
    pub title: String,
    pub favorite: bool,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub backdrop_url: Option<String>,
    #[serde(default)]
    pub year: Option<i64>,
}

pub async fn favorite(
    State(state): State<AppState>,
    Json(input): Json<FavoriteRequest>,
) -> AppResult<Json<Value>> {
    let key = providers::build_target_id(&input.imdb_id, &input.media_type, None, None);
    let conn = state.db.lock().await;

    if input.favorite {
        conn.execute(
            "INSERT INTO catalog_favorites \
                (key, imdb_id, media_type, title, poster_url, backdrop_url, year, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) \
             ON CONFLICT(key) DO NOTHING",
            rusqlite::params![
                key,
                input.imdb_id,
                input.media_type,
                input.title,
                input.poster_url,
                input.backdrop_url,
                input.year,
                crate::db::now_ms(),
            ],
        )?;
    } else {
        conn.execute("DELETE FROM catalog_favorites WHERE key = ?1", [&key])?;
    }

    Ok(Json(json!({ "key": key, "favorite": input.favorite })))
}

/// `POST /api/v1/catalog/watched` — toggle a catalog item's title-level watched
/// flag, then best-effort push the change to the tracker provider.
#[derive(Deserialize)]
pub struct WatchedRequest {
    pub imdb_id: String,
    pub media_type: String,
    pub title: String,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub backdrop_url: Option<String>,
    #[serde(default)]
    pub year: Option<i64>,
    pub watched: bool,
}

pub async fn watched(
    State(state): State<AppState>,
    Json(input): Json<WatchedRequest>,
) -> AppResult<Json<Value>> {
    let key = providers::build_target_id(&input.imdb_id, &input.media_type, None, None);
    {
        let conn = state.db.lock().await;
        conn.execute(
            "INSERT INTO catalog_watched \
                (key, imdb_id, media_type, title, poster_url, backdrop_url, year, watched, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
             ON CONFLICT(key) DO UPDATE SET \
                watched = excluded.watched, \
                title = excluded.title, \
                poster_url = COALESCE(excluded.poster_url, catalog_watched.poster_url), \
                backdrop_url = COALESCE(excluded.backdrop_url, catalog_watched.backdrop_url), \
                year = COALESCE(excluded.year, catalog_watched.year), \
                updated_at = excluded.updated_at",
            rusqlite::params![
                key,
                input.imdb_id,
                input.media_type,
                input.title,
                input.poster_url,
                input.backdrop_url,
                input.year,
                input.watched as i64,
                crate::db::now_ms(),
            ],
        )?;
        // Keep resume state coherent: marking watched clears the title (or, for
        // a series, all of its episodes) out of Continue Watching; unwatching
        // leaves existing positions intact so they can resurface.
        conn.execute(
            "UPDATE catalog_progress SET completed = ?2, updated_at = ?3 WHERE imdb_id = ?1",
            rusqlite::params![input.imdb_id, input.watched as i64, crate::db::now_ms()],
        )?;
    }

    // Fire-and-forget provider sync; a tracker failure never fails the request.
    let tracker = crate::tracking::active(&state);
    let item = crate::tracking::WatchItem {
        imdb_id: input.imdb_id.clone(),
        media_type: input.media_type.clone(),
        title: input.title.clone(),
        year: input.year,
        season: None,
        episode: None,
    };
    if let Err(message) = tracker.mark_watched(&state.db, &item, input.watched).await {
        tracing::warn!(target: "tracking", "mark_watched: {message}");
    }

    Ok(Json(json!({ "key": key, "watched": input.watched })))
}

/// Resume position for a catalog target id, or `None` when none is stored.
async fn catalog_resume(state: &AppState, key: &str) -> Option<Value> {
    let conn = state.db.lock().await;
    conn.query_row(
        "SELECT position_ms, duration_ms, completed FROM catalog_progress WHERE key = ?1",
        [key],
        |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<i64>>(1)?,
                r.get::<_, i64>(2)? != 0,
            ))
        },
    )
    .optional()
    .ok()
    .flatten()
    .map(|(position_ms, duration_ms, completed)| {
        json!({
            "position_ms": position_ms,
            "duration_ms": duration_ms,
            "completed": completed,
        })
    })
}

/// The set of `imdb_id`s present in `table` for the given ids (`extra_where`
/// narrows the query, e.g. `AND watched = 1`). Indexed and parameterized, so a
/// shelf of 30 cards costs one query per flag.
pub(crate) fn ids_set(
    conn: &rusqlite::Connection,
    table: &str,
    extra_where: &str,
    ids: &[String],
) -> HashSet<String> {
    let mut set = HashSet::new();
    if ids.is_empty() {
        return set;
    }
    let placeholders = (1..=ids.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!("SELECT imdb_id FROM {table} WHERE imdb_id IN ({placeholders}) {extra_where}");
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return set;
    };
    if let Ok(rows) = stmt.query_map(rusqlite::params_from_iter(ids.iter()), |r| {
        r.get::<_, String>(0)
    }) {
        for row in rows.flatten() {
            set.insert(row);
        }
    }
    set
}

/// Attach `watched` / `favorite` flags to already-shaped catalog items.
fn apply_flags(items: &mut [Value], watched: &HashSet<String>, favorites: &HashSet<String>) {
    for item in items.iter_mut() {
        let Some(id) = item
            .get("imdb_id")
            .and_then(|v| v.as_str())
            .map(str::to_owned)
        else {
            continue;
        };
        item["watched"] = json!(watched.contains(&id));
        item["favorite"] = json!(favorites.contains(&id));
    }
}

/// Enrich a row of catalog metas with the viewer's watched/favorite flags.
async fn enrich_flags(
    state: &AppState,
    metas: &[providers::stremio::Meta],
    items: &mut [Value],
) {
    let ids: Vec<String> = metas.iter().map(|m| m.id.clone()).collect();
    let (watched, favorites) = {
        let conn = state.db.lock().await;
        (
            ids_set(&conn, "catalog_watched", "AND watched = 1", &ids),
            ids_set(&conn, "catalog_favorites", "", &ids),
        )
    };
    apply_flags(items, &watched, &favorites);
}

/// Shape a [`crate::providers::stremio::Meta`] into the client's catalog item.
fn catalog_item(meta: &providers::stremio::Meta) -> Value {
    json!({
        "imdb_id": meta.id,
        "media_type": meta.meta_type,
        "name": meta.name,
        "year": meta.year,
        "poster_url": meta.poster,
        "backdrop_url": meta.background,
        "description": meta.description,
        "rating": meta.imdb_rating,
        "genres": meta.genres,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::stremio::{Meta, MetaVideo};

    #[test]
    fn cinemeta_owns_only_the_curated_rows() {
        assert!(cinemeta_owns("movie", "top"));
        assert!(cinemeta_owns("series", "imdbRating"));
        // Addon-declared catalogs and unknown ids are not Cinemeta's.
        assert!(!cinemeta_owns("movie", "demo"));
        assert!(!cinemeta_owns("tv", "top"));
    }

    fn sample() -> Meta {
        Meta {
            id: "tt0137523".into(),
            meta_type: "movie".into(),
            name: "Fight Club".into(),
            poster: Some("https://img/p.jpg".into()),
            background: Some("https://img/b.jpg".into()),
            release_info: Some("1999".into()),
            description: Some("An insomniac office worker.".into()),
            year: Some(1999),
            imdb_rating: Some(8.8),
            genres: vec!["Drama".into(), "Thriller".into()],
            cast: vec!["Edward Norton".into(), "Brad Pitt".into()],
            runtime: Some("139 min".into()),
            videos: vec![MetaVideo {
                id: "tt0137523:1:1".into(),
                title: "Pilot".into(),
                season: Some(1),
                episode: Some(1),
                thumbnail: Some("https://ep/1.jpg".into()),
                overview: Some("Starts here.".into()),
            }],
        }
    }

    #[test]
    fn catalog_item_exposes_rating_and_genres() {
        let value = catalog_item(&sample());
        assert_eq!(value["imdb_id"], "tt0137523");
        assert_eq!(value["rating"], 8.8);
        assert_eq!(value["genres"], json!(["Drama", "Thriller"]));
        // Row items intentionally omit the heavier detail-only fields.
        assert!(value.get("cast").is_none());
        assert!(value.get("runtime").is_none());
    }

    #[test]
    fn meta_detail_exposes_rating_genres_cast_runtime_and_episodes() {
        let value = meta_detail(&sample());
        assert_eq!(value["rating"], 8.8);
        assert_eq!(value["genres"], json!(["Drama", "Thriller"]));
        assert_eq!(value["cast"], json!(["Edward Norton", "Brad Pitt"]));
        assert_eq!(value["runtime"], "139 min");
        assert_eq!(value["episodes"][0]["id"], "tt0137523:1:1");
        assert_eq!(value["episodes"][0]["season"], 1);
        assert_eq!(value["episodes"][0]["title"], "Pilot");
    }

    #[test]
    fn apply_flags_marks_watched_and_favorite_items() {
        let mut items = vec![
            catalog_item(&sample()),
            json!({ "imdb_id": "tt0111161", "name": "Other" }),
        ];
        let watched: HashSet<String> = ["tt0137523".to_owned()].into_iter().collect();
        let favorites: HashSet<String> = ["tt0111161".to_owned()].into_iter().collect();
        apply_flags(&mut items, &watched, &favorites);

        assert_eq!(items[0]["watched"], true);
        assert_eq!(items[0]["favorite"], false);
        assert_eq!(items[1]["watched"], false);
        assert_eq!(items[1]["favorite"], true);
    }
}
