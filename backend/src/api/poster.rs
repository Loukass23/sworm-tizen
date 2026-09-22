//! Placeholder artwork, generated server-side as SVG so every item has a real,
//! local `image_url` until (or instead of) remote artwork from a provider.
//!
//! Two shapes are produced: a landscape `poster` (16:9, 640×360) used by cards
//! and the Smart Hub preview, and a wide `backdrop` (1920×1080) used by the Hero.

use axum::extract::{Path, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use rusqlite::OptionalExtension;

use crate::error::{AppError, AppResult};
use crate::AppState;

pub async fn poster(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> AppResult<Response> {
    let title = media_title(&state, id).await?;
    Ok(svg_response(placeholder_svg(&title)))
}

pub async fn backdrop(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> AppResult<Response> {
    let title = media_title(&state, id).await?;
    Ok(svg_response(backdrop_svg(&title)))
}

pub async fn series_poster(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> AppResult<Response> {
    let title = series_title(&state, id).await?;
    Ok(svg_response(placeholder_svg(&title)))
}

pub async fn series_backdrop(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> AppResult<Response> {
    let title = series_title(&state, id).await?;
    Ok(svg_response(backdrop_svg(&title)))
}

async fn media_title(state: &AppState, id: i64) -> AppResult<String> {
    let conn = state.db.lock().await;
    conn.query_row("SELECT title FROM media_items WHERE id = ?1", [id], |r| r.get(0))
        .optional()?
        .ok_or(AppError::NotFound)
}

async fn series_title(state: &AppState, id: i64) -> AppResult<String> {
    let conn = state.db.lock().await;
    conn.query_row("SELECT title FROM series WHERE id = ?1", [id], |r| r.get(0))
        .optional()?
        .ok_or(AppError::NotFound)
}

fn svg_response(svg: String) -> Response {
    ([(header::CONTENT_TYPE, "image/svg+xml")], svg).into_response()
}

/// 16:9 card placeholder (640×360).
pub fn placeholder_svg(title: &str) -> String {
    let (hue, hue2) = title_hues(title);
    let safe = xml_escape(title);
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl({hue},45%,22%)"/><stop offset="1" stop-color="hsl({hue2},50%,8%)"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><text x="32" y="196" font-family="sans-serif" font-size="36" font-weight="bold" fill="#ffffff">{safe}</text></svg>"##
    )
}

/// 16:9 Hero placeholder (1920×1080), with the title low-left like a real
/// backdrop.
pub fn backdrop_svg(title: &str) -> String {
    let (hue, hue2) = title_hues(title);
    let safe = xml_escape(title);
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl({hue},42%,20%)"/><stop offset="0.55" stop-color="hsl({hue2},48%,11%)"/><stop offset="1" stop-color="hsl({hue},40%,5%)"/></linearGradient></defs><rect width="1920" height="1080" fill="url(#g)"/><text x="96" y="908" font-family="sans-serif" font-size="64" font-weight="bold" fill="#ffffff" opacity="0.9">{safe}</text></svg>"##
    )
}

fn title_hues(title: &str) -> (u32, u32) {
    let hue = title
        .bytes()
        .fold(0u32, |h, b| (h.wrapping_mul(31).wrapping_add(b as u32)) % 360);
    let hue2 = (hue + 40) % 360;
    (hue, hue2)
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for c in input.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(c),
        }
    }
    out
}
