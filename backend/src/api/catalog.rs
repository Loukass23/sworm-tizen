//! Cinemeta-backed discovery: dashboard catalog rows, free-text search, meta
//! detail (with series episodes) and stream resolution for catalog items.
//!
//! Catalog items are *remote* metas — they have an IMDb id but no local
//! `media_items` row. Playback therefore resolves straight through the provider
//! pipeline (`resolve_stream_url`) using the known IMDb id, with no title
//! lookup step.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::AppResult;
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

/// `GET /api/v1/catalogs` — the dashboard shelf definitions.
pub async fn list() -> Json<Value> {
    let catalogs: Vec<Value> = CATALOG_ROWS
        .iter()
        .map(|(media_type, id, name)| {
            json!({ "media_type": media_type, "id": id, "name": name })
        })
        .collect();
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
    let addon = meta_addon(&state);
    let metas = addon
        .catalog(&media_type, &id)
        .await
        .map_err(super::streams::map_provider_error)?;
    let items: Vec<Value> = metas.iter().map(catalog_item).collect();
    Ok(Json(json!({ "items": items })))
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

    Ok(Json(json!({
        "imdb_id": meta.id,
        "media_type": meta.meta_type,
        "name": meta.name,
        "year": meta.year,
        "poster_url": meta.poster,
        "backdrop_url": meta.background,
        "description": meta.description,
        "episodes": episodes,
    })))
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
    let items: Vec<Value> = metas.iter().map(catalog_item).collect();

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
            Ok(Json(json!({ "stream_url": resolved.url, "stream": meta })))
        }
        None => Err(crate::error::AppError::BadGateway(
            "no playable stream found for this title".to_owned(),
        )),
    }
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
    })
}
