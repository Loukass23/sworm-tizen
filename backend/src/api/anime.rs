use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::providers::anime::{AnimeResolver, MetadataCache};
use crate::providers::ReqwestTransport;
use crate::AppState;

#[derive(Deserialize)]
pub struct SearchQuery {
    q: String,
}

/// Search upstream anime metadata (Jikan). Results are not cached here; use
/// `/api/v1/anime/{id}` to fetch and cache a specific title.
pub async fn search(
    State(state): State<AppState>,
    Query(query): Query<SearchQuery>,
) -> AppResult<Json<Value>> {
    let transport = Arc::new(ReqwestTransport::new(state.http.clone()));
    let resolver = AnimeResolver::new(transport);
    let results = resolver
        .search(&query.q)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(Json(json!({ "results": results })))
}

/// Fetch anime metadata by MAL id, caching it in SQLite to avoid rate limiting.
pub async fn details(
    State(state): State<AppState>,
    Path(mal_id): Path<String>,
) -> AppResult<Json<Value>> {
    let cache = MetadataCache::new(state.db.clone());
    if let Some(meta) = cache.get("jikan", &mal_id).await {
        return Ok(Json(json!(meta)));
    }

    let transport = Arc::new(ReqwestTransport::new(state.http.clone()));
    let resolver = AnimeResolver::new(transport);
    let meta = resolver
        .details(&mal_id)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;

    cache
        .put(&meta)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;

    Ok(Json(json!(meta)))
}
