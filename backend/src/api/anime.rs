use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::providers::anime::{AnimeResolver, MetadataCache};
use crate::providers::ReqwestTransport;
use crate::AppState;

/// Jikan allows ~3 requests/second, so the browse rails are fetched with a
/// small gap between them rather than in a burst.
const RAIL_SPACING: Duration = Duration::from_millis(400);

#[derive(Deserialize)]
pub struct SearchQuery {
    q: String,
}

/// `GET /api/v1/anime/browse` — the Anime room's rails (top airing, most
/// popular, most favourited, top movies).
///
/// Each rail is fetched independently: a rate limit or upstream hiccup drops
/// only that rail rather than emptying the whole room.
pub async fn browse(State(state): State<AppState>) -> AppResult<Json<Value>> {
    const RAILS: &[(&str, &str)] = &[
        ("filter=airing", "Top Airing"),
        ("filter=bypopularity", "Most Popular"),
        ("filter=favorite", "Most Favorited"),
        ("type=movie", "Top Movies"),
    ];

    let transport = Arc::new(ReqwestTransport::new(state.http.clone()));
    let resolver = AnimeResolver::new(transport);

    let mut rails: Vec<Value> = Vec::new();
    for (index, (query, title)) in RAILS.iter().enumerate() {
        if index > 0 {
            tokio::time::sleep(RAIL_SPACING).await;
        }
        if let Ok(items) = resolver.top(query, 20).await
            && !items.is_empty()
        {
            let mut values = items_to_values(&items);
            attach_anime_favorites(&state, &mut values).await;
            rails.push(json!({ "id": query, "title": title, "items": values }));
        }
    }

    // Jikan's *filtered* rails return 5xx whenever its MyAnimeList upstream is
    // flaky (Jikan proxies MAL). The unfiltered top list usually still answers,
    // so fall back to it rather than leaving the Anime room empty.
    if rails.is_empty()
        && let Ok(items) = resolver.top("", 24).await
        && !items.is_empty()
    {
        let mut values = items_to_values(&items);
        attach_anime_favorites(&state, &mut values).await;
        rails.push(json!({ "id": "top", "title": "Top Anime", "items": values }));
    }

    Ok(Json(json!({ "rails": rails })))
}

/// Serialize resolver items so per-user flags (`favorite`) can be attached.
fn items_to_values(items: &[crate::providers::AnimeMetadata]) -> Vec<Value> {
    items
        .iter()
        .map(|item| serde_json::to_value(item).unwrap_or(Value::Null))
        .collect()
}

/// Mark each anime item that the user favorited (keyed by `mal-<id>`), reusing
/// the same `catalog_favorites` table as catalog cards.
async fn attach_anime_favorites(state: &AppState, items: &mut [Value]) {
    let ids: Vec<String> = items
        .iter()
        .filter_map(|item| {
            item.get("external_id")
                .and_then(|v| v.as_str())
                .map(|id| format!("mal-{id}"))
        })
        .collect();
    if ids.is_empty() {
        return;
    }
    let favorites = {
        let conn = state.db.lock().await;
        super::catalog::ids_set(&conn, "catalog_favorites", "", &ids)
    };
    for item in items.iter_mut() {
        let Some(key) = item
            .get("external_id")
            .and_then(|v| v.as_str())
            .map(|id| format!("mal-{id}"))
        else {
            continue;
        };
        item["favorite"] = json!(favorites.contains(&key));
    }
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
