use axum::extract::{Query, State};
use axum::Json;
use rusqlite::types::Value;

use crate::error::{AppError, AppResult};
use crate::models::{LibraryKind, LibraryPage, MediaKind, MediaSummary, Progress};
use crate::AppState;

#[derive(Debug, serde::Deserialize, Default)]
pub struct LibraryQuery {
    kind: Option<String>,
    series_id: Option<i64>,
    sort: Option<String>,
    order: Option<String>,
    page: Option<u32>,
    per_page: Option<u32>,
    q: Option<String>,
    favorite: Option<bool>,
    progress: Option<String>,
}

pub async fn list(
    State(state): State<AppState>,
    Query(query): Query<LibraryQuery>,
) -> AppResult<Json<LibraryPage>> {
    let page = query.page.unwrap_or(1).max(1);
    let per_page = query.per_page.unwrap_or(50).clamp(1, 200);

    // Optional absolute base for generated placeholder URLs. When unset the URL
    // stays relative, which works through the Vite dev proxy; on-device
    // `SWORMHARBOR_PUBLIC_URL` is set so the TV can resolve it.
    let base = state
        .config
        .public_url
        .clone()
        .map(|u| u.trim_end_matches('/').to_owned())
        .unwrap_or_default();

    let sort_col = match query.sort.as_deref() {
        None | Some("added_at") => "m.added_at",
        Some("updated_at") => "m.updated_at",
        Some("title") => "m.title COLLATE NOCASE",
        Some("year") => "m.year",
        Some("progress") => "ps.updated_at",
        Some(other) => return Err(AppError::BadRequest(format!("unknown sort: {other}"))),
    };
    let order = match query.order.as_deref() {
        None | Some("desc") => "DESC",
        Some("asc") => "ASC",
        Some(other) => return Err(AppError::BadRequest(format!("unknown order: {other}"))),
    };

    let mut clauses: Vec<String> = Vec::new();
    let mut params: Vec<Value> = Vec::new();

    if let Some(kind) = query.kind.as_deref() {
        let kind = LibraryKind::parse(kind)
            .ok_or_else(|| AppError::BadRequest(format!("unknown kind: {kind}")))?;
        clauses.push("l.kind = ?".to_owned());
        params.push(Value::Text(kind.as_str().to_owned()));
    }
    if let Some(series_id) = query.series_id {
        clauses.push("m.series_id = ?".to_owned());
        params.push(Value::Integer(series_id));
    }
    if let Some(q) = query.q.as_deref().filter(|s| !s.is_empty()) {
        clauses.push("m.title LIKE ?".to_owned());
        params.push(Value::Text(format!("%{q}%")));
    }
    if let Some(fav) = query.favorite {
        clauses.push(
            if fav {
                "fav.media_id IS NOT NULL"
            } else {
                "fav.media_id IS NULL"
            }
            .to_owned(),
        );
    }
    match query.progress.as_deref() {
        None => {}
        Some("resume") | Some("inprogress") => {
            clauses.push(
                "ps.media_id IS NOT NULL AND ps.position_ms > 0 AND ps.completed = 0".to_owned(),
            );
        }
        Some("completed") => {
            clauses.push("ps.completed = 1".to_owned());
        }
        Some("unwatched") => {
            clauses.push("(ps.media_id IS NULL OR ps.position_ms = 0)".to_owned());
        }
        Some(other) => {
            return Err(AppError::BadRequest(format!(
                "unknown progress filter: {other}"
            )))
        }
    }

    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };

    let total: i64 = {
        let sql = format!(
            "SELECT COUNT(*) FROM media_items m \
             JOIN libraries l ON l.id = m.library_id \
             LEFT JOIN favorites fav ON fav.media_id = m.id \
             LEFT JOIN playback_state ps ON ps.media_id = m.id \
             {where_sql}"
        );
        let conn = state.db.lock().await;
        conn.query_row(&sql, rusqlite::params_from_iter(params.iter()), |r| r.get(0))?
    };

    let mut data_params = params;
    data_params.push(Value::Integer(per_page as i64));
    data_params.push(Value::Integer((page as i64 - 1) * per_page as i64));

    let items: Vec<MediaSummary> = {
        let sql = format!(
            "SELECT m.id, m.kind, m.title, m.year, m.resolution, m.duration_ms, m.added_at, \
             CASE WHEN fav.media_id IS NULL THEN 0 ELSE 1 END, \
             ps.position_ms, ps.duration_ms, ps.completed, \
             s2.title, m.season_number, m.episode_number, \
             m.poster_url, m.backdrop_url, s2.poster_url, s2.backdrop_url \
             FROM media_items m \
             JOIN libraries l ON l.id = m.library_id \
             LEFT JOIN favorites fav ON fav.media_id = m.id \
             LEFT JOIN playback_state ps ON ps.media_id = m.id \
             LEFT JOIN series s2 ON s2.id = m.series_id \
             {where_sql} \
             ORDER BY {sort_col} {order} LIMIT ? OFFSET ?"
        );
        let conn = state.db.lock().await;
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(data_params.iter()), |r| {
            let id = r.get::<_, i64>(0)?;
            let kind = MediaKind::parse(&r.get::<_, String>(1)?).unwrap_or(MediaKind::Movie);
            let title = r.get::<_, String>(2)?;
            let year = r.get::<_, Option<i64>>(3)?;
            let resolution = r.get::<_, Option<String>>(4)?;
            let duration_ms = r.get::<_, Option<i64>>(5)?;
            let added_at = r.get::<_, i64>(6)?;
            let favorite = r.get::<_, i64>(7)? != 0;
            let position_ms = r.get::<_, Option<i64>>(8)?;
            let progress_duration = r.get::<_, Option<i64>>(9)?;
            let completed = r.get::<_, Option<i64>>(10)?.unwrap_or(0) != 0;
            let series_title = r.get::<_, Option<String>>(11)?;
            let season_number = r.get::<_, Option<i64>>(12)?;
            let episode_number = r.get::<_, Option<i64>>(13)?;
            let media_poster = r.get::<_, Option<String>>(14)?;
            let media_backdrop = r.get::<_, Option<String>>(15)?;
            let series_poster = r.get::<_, Option<String>>(16)?;
            let series_backdrop = r.get::<_, Option<String>>(17)?;

            let progress = position_ms.map(|p| Progress {
                position_ms: p,
                duration_ms: progress_duration,
                completed,
            });

            Ok(MediaSummary {
                id,
                kind,
                title,
                year,
                resolution,
                duration_ms,
                poster_url: Some(crate::models::artwork_or_placeholder(
                    media_poster.or(series_poster),
                    &base,
                    id,
                    "poster",
                )),
                backdrop_url: Some(crate::models::artwork_or_placeholder(
                    media_backdrop.or(series_backdrop),
                    &base,
                    id,
                    "backdrop",
                )),
                series_title,
                season_number,
                episode_number,
                added_at,
                favorite,
                watched: completed,
                progress,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let has_more = (page as i64) * (per_page as i64) < total;

    Ok(Json(LibraryPage {
        items,
        page,
        per_page,
        total,
        has_more,
    }))
}
