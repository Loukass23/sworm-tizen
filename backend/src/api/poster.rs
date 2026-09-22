//! Placeholder poster art, generated server-side as an SVG so the Smart Hub
//! preview has a real, local `image_url` until real art lands from providers.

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
    let conn = state.db.lock().await;
    let title: Option<String> = conn
        .query_row("SELECT title FROM media_items WHERE id = ?1", [id], |r| r.get(0))
        .optional()?;
    let Some(title) = title else {
        return Err(AppError::NotFound);
    };

    Ok(([(header::CONTENT_TYPE, "image/svg+xml")], placeholder_svg(&title)).into_response())
}

pub fn placeholder_svg(title: &str) -> String {
    let hue = title
        .bytes()
        .fold(0u32, |h, b| (h.wrapping_mul(31).wrapping_add(b as u32)) % 360);
    let hue2 = (hue + 40) % 360;
    let safe = xml_escape(title);
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl({hue},45%,22%)"/><stop offset="1" stop-color="hsl({hue2},50%,8%)"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><text x="32" y="196" font-family="sans-serif" font-size="36" font-weight="bold" fill="#ffffff">{safe}</text></svg>"##
    )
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
