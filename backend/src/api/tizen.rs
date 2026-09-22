//! Samsung Smart Hub "Dynamic Preview" generator.
//!
//! Serves `GET /api/v1/tizen/preview.json` in the exact Samsung preview
//! schema: a root `sections` array, each section a `tiles` array, and each
//! tile carrying `image_url`, `action_data` (a JSON string containing
//! `{"action_data":{"streamId":"..."}}`), `title` and `subtitle`.

use axum::extract::State;
use axum::Json;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::AppState;

const PREVIEW_LIMIT: i64 = 10;

#[derive(Serialize)]
struct PreviewTile {
    image_url: String,
    action_data: String,
    title: String,
    subtitle: String,
}

#[derive(Serialize)]
struct PreviewSection {
    tiles: Vec<PreviewTile>,
}

enum PreviewKind {
    ContinueWatching,
    RecentlyAdded,
}

struct PreviewRow {
    id: i64,
    kind: String,
    title: String,
    series_title: Option<String>,
    season_number: Option<i64>,
    episode_number: Option<i64>,
    resolution: Option<String>,
    year: Option<i64>,
}

pub async fn preview(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let base = state
        .config
        .public_url
        .clone()
        .map(|u| u.trim_end_matches('/').to_owned())
        .unwrap_or_else(|| "http://localhost:8080".to_owned());

    let conn = state.db.lock().await;

    let continue_watching = query_preview(&conn, PreviewKind::ContinueWatching, PREVIEW_LIMIT)?;
    let recently_added = query_preview(&conn, PreviewKind::RecentlyAdded, PREVIEW_LIMIT)?;

    let mut sections = Vec::with_capacity(2);
    if !continue_watching.is_empty() {
        sections.push(build_section(&base, continue_watching));
    }
    if !recently_added.is_empty() {
        sections.push(build_section(&base, recently_added));
    }

    Ok(Json(json!({ "sections": sections })))
}

fn build_section(base: &str, rows: Vec<PreviewRow>) -> PreviewSection {
    let tiles = rows
        .into_iter()
        .map(|row| {
            let (title, subtitle) = compose_title(&row);
            let action = json!({ "action_data": { "streamId": row.id.to_string() } });
            PreviewTile {
                image_url: format!("{base}/api/v1/media/{}/poster", row.id),
                action_data: serde_json::to_string(&action).unwrap_or_default(),
                title,
                subtitle,
            }
        })
        .collect();
    PreviewSection { tiles }
}

fn compose_title(row: &PreviewRow) -> (String, String) {
    if row.kind == "episode" && row.series_title.is_some() {
        let title = row.series_title.clone().unwrap_or_default();
        let subtitle = match (row.season_number, row.episode_number) {
            (Some(s), Some(e)) => format!("S{s} · E{e}"),
            _ => row.resolution.clone().unwrap_or_default(),
        };
        (title, subtitle)
    } else {
        let title = row.title.clone();
        let subtitle = row
            .year
            .map(|y| y.to_string())
            .or_else(|| row.resolution.clone())
            .unwrap_or_default();
        (title, subtitle)
    }
}

fn query_preview(conn: &Connection, kind: PreviewKind, limit: i64) -> AppResult<Vec<PreviewRow>> {
    let sql = match kind {
        PreviewKind::ContinueWatching => {
            "SELECT m.id, m.kind, m.title, s.title, m.season_number, m.episode_number, m.resolution, m.year \
             FROM media_items m \
             LEFT JOIN series s ON s.id = m.series_id \
             JOIN playback_state ps ON ps.media_id = m.id \
             WHERE ps.position_ms > 0 AND ps.completed = 0 \
             ORDER BY ps.updated_at DESC LIMIT ?1"
        }
        PreviewKind::RecentlyAdded => {
            "SELECT m.id, m.kind, m.title, s.title, m.season_number, m.episode_number, m.resolution, m.year \
             FROM media_items m \
             LEFT JOIN series s ON s.id = m.series_id \
             ORDER BY m.added_at DESC LIMIT ?1"
        }
    };

    let mut stmt = conn.prepare(sql).map_err(AppError::from)?;
    let rows = stmt
        .query_map([limit], |r| {
            Ok(PreviewRow {
                id: r.get(0)?,
                kind: r.get(1)?,
                title: r.get(2)?,
                series_title: r.get(3)?,
                season_number: r.get(4)?,
                episode_number: r.get(5)?,
                resolution: r.get(6)?,
                year: r.get(7)?,
            })
        })
        .map_err(AppError::from)?;

    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}
