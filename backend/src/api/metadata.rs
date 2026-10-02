//! Enriched metadata API.
//!
//! Blends Cinemeta, TMDB, and TVDB to provide complete title detail:
//! top cast with profile photos, director/writer crew, canonical ratings,
//! high-resolution backdrops, and TVDB episode order.

use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::providers::tmdb::get_tmdb_client;
use crate::providers::tvdb::get_tvdb_client;
use crate::AppState;

#[derive(Deserialize)]
pub struct MetaPath {
    pub media_type: String,
    pub imdb_id: String,
}

/// `GET /api/v1/metadata/{media_type}/{imdb_id}` — enriched metadata
pub async fn enriched_detail(
    State(state): State<AppState>,
    Path(MetaPath { media_type, imdb_id }): Path<MetaPath>,
) -> AppResult<Json<Value>> {
    // 1. Fetch Cinemeta metadata as baseline
    let base_meta = match super::catalog::fetch_meta(&state, &media_type, &imdb_id).await {
        Ok(m) => super::catalog::meta_detail(&m),
        Err(_) => json!({
            "imdb_id": imdb_id,
            "media_type": media_type,
            "name": imdb_id,
        }),
    };

    let mut result = base_meta;

    // 2. If TMDB client is available, enrich with TMDB details
    if let Some(tmdb) = get_tmdb_client(&state).await {
        if let Some((kind, tmdb_id)) = tmdb.find_by_imdb(&imdb_id).await {
            let tmdb_data = if kind == "tv" || media_type == "series" {
                tmdb.tv_detail(tmdb_id).await
            } else {
                tmdb.movie_detail(tmdb_id).await
            };

            if let Some(tmdb_val) = tmdb_data {
                // Attach TMDB rating
                if let Some(vote) = tmdb_val.get("vote_average").and_then(|v| v.as_f64()) {
                    if vote > 0.0 {
                        result["tmdb_rating"] = json!(vote);
                    }
                }

                // Attach backdrop if missing or higher quality
                if let Some(bg) = tmdb_val.get("backdrop_path").and_then(|s| s.as_str()) {
                    result["backdrop_url"] = json!(format!("https://image.tmdb.org/t/p/w1280{bg}"));
                }

                // Extract rich cast with character names and profile photos
                if let Some(cast_arr) = tmdb_val
                    .get("credits")
                    .and_then(|c| c.get("cast"))
                    .and_then(|a| a.as_array())
                {
                    let rich_cast: Vec<Value> = cast_arr
                        .iter()
                        .take(12)
                        .map(|m| {
                            let name = m.get("name").and_then(|n| n.as_str()).unwrap_or_default();
                            let character = m.get("character").and_then(|c| c.as_str()).unwrap_or_default();
                            let profile = m
                                .get("profile_path")
                                .and_then(|p| p.as_str())
                                .map(|p| format!("https://image.tmdb.org/t/p/w185{p}"));
                            let person_id = m.get("id").and_then(|i| i.as_u64());

                            json!({
                                "id": person_id,
                                "name": name,
                                "character": character,
                                "profile_url": profile,
                            })
                        })
                        .collect();

                    if !rich_cast.is_empty() {
                        result["rich_cast"] = json!(rich_cast);
                    }
                }

                // Extract director / writer crew
                if let Some(crew_arr) = tmdb_val
                    .get("credits")
                    .and_then(|c| c.get("crew"))
                    .and_then(|a| a.as_array())
                {
                    let mut directors = Vec::new();
                    let mut writers = Vec::new();
                    for m in crew_arr {
                        let job = m.get("job").and_then(|j| j.as_str()).unwrap_or_default();
                        let name = m.get("name").and_then(|n| n.as_str()).unwrap_or_default();
                        if job.eq_ignore_ascii_case("director") {
                            directors.push(name.to_owned());
                        } else if job.eq_ignore_ascii_case("writer") || job.eq_ignore_ascii_case("screenplay") {
                            writers.push(name.to_owned());
                        }
                    }
                    if !directors.is_empty() {
                        result["directors"] = json!(directors);
                    }
                    if !writers.is_empty() {
                        result["writers"] = json!(writers);
                    }
                }
            }
        }
    }

    // 3. If series and TVDB client available, enrich episode ordering
    if media_type == "series" || result.get("media_type").and_then(|m| m.as_str()) == Some("series") {
        if let Some(tvdb) = get_tvdb_client(&state).await {
            let title = result.get("name").and_then(|n| n.as_str()).unwrap_or(&imdb_id);
            if let Some(tvdb_id) = tvdb.search_series(title).await {
                if let Some(episodes) = tvdb.episodes_aired(tvdb_id).await {
                    result["tvdb_episodes"] = json!(episodes);
                }
            }
        }
    }

    Ok(Json(result))
}

/// `GET /api/v1/metadata/person/{person_id}` — actor/director details
pub async fn person_detail(
    State(state): State<AppState>,
    Path(person_id): Path<u64>,
) -> AppResult<Json<Value>> {
    let tmdb = get_tmdb_client(&state)
        .await
        .ok_or_else(|| AppError::BadRequest("TMDB not configured".to_owned()))?;

    let person = tmdb
        .person(person_id)
        .await
        .ok_or(AppError::NotFound)?;

    Ok(Json(person))
}

/// `GET /api/v1/metadata/ratings/{imdb_id}` — multi-source ratings
pub async fn ratings(
    State(state): State<AppState>,
    Path(imdb_id): Path<String>,
) -> AppResult<Json<Value>> {
    let mut ratings = serde_json::Map::new();

    if let Some(tmdb) = get_tmdb_client(&state).await {
        if let Some((kind, tmdb_id)) = tmdb.find_by_imdb(&imdb_id).await {
            let detail = if kind == "tv" {
                tmdb.tv_detail(tmdb_id).await
            } else {
                tmdb.movie_detail(tmdb_id).await
            };
            if let Some(v) = detail {
                if let Some(vote) = v.get("vote_average").and_then(|va| va.as_f64()) {
                    ratings.insert("tmdb".to_owned(), json!(vote));
                }
            }
        }
    }

    Ok(Json(json!({ "ratings": ratings })))
}
