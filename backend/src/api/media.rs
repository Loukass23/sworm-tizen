use std::collections::{BTreeMap, HashMap, HashSet};

use axum::extract::{Path, State};
use axum::Json;
use rusqlite::{Connection, OptionalExtension};

use crate::error::{AppError, AppResult};
use crate::models::{EpisodeRef, MediaDetail, MediaKind, Progress, Season, SeriesDetail, StreamMeta};
use crate::providers::ResolvedStream;
use crate::AppState;

pub async fn detail(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> AppResult<Json<MediaDetail>> {
    let base = state
        .config
        .public_url
        .clone()
        .map(|u| u.trim_end_matches('/').to_owned())
        .unwrap_or_default();

    let conn = state.db.lock().await;

    let row = conn
        .query_row(
            "SELECT m.kind, m.title, m.year, m.resolution, m.duration_ms, m.width, m.height, \
                    m.size_bytes, m.mime_type, m.relative_path, m.season_number, m.episode_number, \
                    m.series_id, m.added_at, m.updated_at, s.title, \
                    m.poster_url, m.backdrop_url, s.poster_url, s.backdrop_url \
             FROM media_items m LEFT JOIN series s ON s.id = m.series_id WHERE m.id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                    r.get::<_, Option<i64>>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, Option<i64>>(10)?,
                    r.get::<_, Option<i64>>(11)?,
                    r.get::<_, Option<i64>>(12)?,
                    r.get::<_, i64>(13)?,
                    r.get::<_, i64>(14)?,
                    r.get::<_, Option<String>>(15)?,
                    r.get::<_, Option<String>>(16)?,
                    r.get::<_, Option<String>>(17)?,
                    r.get::<_, Option<String>>(18)?,
                    r.get::<_, Option<String>>(19)?,
                ))
            },
        )
        .optional()?
        .ok_or(AppError::NotFound)?;

    let (
        kind_str,
        title,
        year,
        resolution,
        duration_ms,
        width,
        height,
        size_bytes,
        mime_type,
        relative_path,
        season_number,
        episode_number,
        series_id,
        added_at,
        updated_at,
        series_title,
        media_poster,
        media_backdrop,
        series_poster,
        series_backdrop,
    ) = row;

    let kind = MediaKind::parse(&kind_str)
        .ok_or_else(|| AppError::Internal("invalid media kind in database".to_owned()))?;

    let favorite: bool = conn
        .query_row("SELECT 1 FROM favorites WHERE media_id = ?1", [id], |_| Ok(()))
        .optional()?
        .is_some();

    let resume = progress_for(&conn, id)?;
    let watched = resume.as_ref().map(|p| p.completed).unwrap_or(false);
    drop(conn);

    // A zero-byte entry means the library points at a release that is not on
    // disk (a scanner placeholder), so resolve a real stream from the
    // configured addons instead of handing the player an empty file.
    let local_url = format!("/media/{}", crate::models::encode_path(&relative_path));
    let (stream_url, stream) = if size_bytes > 0 {
        (local_url, None)
    } else {
        match resolve_remote(
            &state,
            kind,
            &title,
            series_title.as_deref(),
            year,
            season_number,
            episode_number,
        )
        .await
        {
            Some(resolved) => {
                let meta = stream_meta(&resolved);
                (resolved.url, Some(meta))
            }
            None => (local_url, None),
        }
    };

    Ok(Json(MediaDetail {
        id,
        kind,
        title,
        year,
        resolution,
        duration_ms,
        width,
        height,
        size_bytes,
        mime_type,
        stream_url,
        stream,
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
        season_number,
        episode_number,
        series_id,
        series_title,
        added_at,
        updated_at,
        favorite,
        watched,
        resume,
    }))
}

pub async fn series_detail(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> AppResult<Json<SeriesDetail>> {
    let conn = state.db.lock().await;

    let (title, year, overview, poster_url, backdrop_url) = conn
        .query_row(
            "SELECT title, year, overview, poster_url, backdrop_url FROM series WHERE id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            },
        )
        .optional()?
        .ok_or(AppError::NotFound)?;

    let mut stmt = conn.prepare(
        "SELECT id, season_number, episode_number, title, resolution, duration_ms \
         FROM media_items WHERE series_id = ?1 ORDER BY season_number, episode_number",
    )?;
    let episodes = stmt
        .query_map([id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<i64>>(1)?,
                r.get::<_, Option<i64>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<i64>>(5)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut progress_map: HashMap<i64, Progress> = HashMap::new();
    let mut favorite_set: HashSet<i64> = HashSet::new();
    if !episodes.is_empty() {
        let mut ps = conn.prepare(
            "SELECT media_id, position_ms, duration_ms, completed FROM playback_state \
             WHERE media_id IN (SELECT id FROM media_items WHERE series_id = ?1)",
        )?;
        let rows = ps.query_map([id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                Progress {
                    position_ms: r.get(1)?,
                    duration_ms: r.get(2)?,
                    completed: r.get::<_, i64>(3)? != 0,
                },
            ))
        })?;
        for row in rows {
            let (mid, progress) = row?;
            progress_map.insert(mid, progress);
        }

        let mut fv = conn.prepare(
            "SELECT media_id FROM favorites \
             WHERE media_id IN (SELECT id FROM media_items WHERE series_id = ?1)",
        )?;
        let rows = fv.query_map([id], |r| r.get::<_, i64>(0))?;
        for row in rows {
            favorite_set.insert(row?);
        }
    }

    let mut seasons_map: BTreeMap<i64, Vec<EpisodeRef>> = BTreeMap::new();
    for (eid, season_number, episode_number, etitle, resolution, duration_ms) in episodes {
        let number = season_number.unwrap_or(1);
        let progress = progress_map.remove(&eid);
        let watched = progress.as_ref().map(|p| p.completed).unwrap_or(false);
        seasons_map.entry(number).or_default().push(EpisodeRef {
            id: eid,
            episode_number,
            title: etitle,
            resolution,
            duration_ms,
            favorite: favorite_set.contains(&eid),
            watched,
            progress,
        });
    }

    let seasons = seasons_map
        .into_iter()
        .map(|(number, episodes)| Season { number, episodes })
        .collect();

    let base = state
        .config
        .public_url
        .clone()
        .map(|u| u.trim_end_matches('/').to_owned())
        .unwrap_or_default();

    Ok(Json(SeriesDetail {
        id,
        title,
        year,
        overview,
        poster_url: Some(
            poster_url.unwrap_or_else(|| format!("{base}/api/v1/series/{id}/poster")),
        ),
        backdrop_url: Some(
            backdrop_url.unwrap_or_else(|| format!("{base}/api/v1/series/{id}/backdrop")),
        ),
        seasons,
    }))
}

/// Resolve a remote stream for a library item that has no local file. Returns
/// `None` when resolution is unavailable or fails, so the caller can fall back
/// to the local path.
#[allow(clippy::too_many_arguments)]
async fn resolve_remote(
    state: &AppState,
    kind: MediaKind,
    title: &str,
    series_title: Option<&str>,
    year: Option<i64>,
    season: Option<i64>,
    episode: Option<i64>,
) -> Option<ResolvedStream> {
    // Episodes are resolved against the *series* title; the per-episode title
    // ("Episode 1") would never match a metadata catalog.
    let (media_type, lookup_title) = match kind {
        MediaKind::Episode => ("series", series_title.unwrap_or(title)),
        MediaKind::Movie => ("movie", title),
    };

    if lookup_title.trim().is_empty() {
        return None;
    }

    let target = super::streams::StreamTarget {
        title: lookup_title.to_owned(),
        year,
        media_type: media_type.to_owned(),
        season,
        episode,
        imdb_id: None,
    };

    super::streams::resolve_stream_url(state, &target).await
}

/// Derive the player's info-overlay diagnostics from a resolved stream's
/// release metadata (Torrentio/TorBox carry codec/size/quality in the name and
/// description).
pub(crate) fn stream_meta(stream: &ResolvedStream) -> StreamMeta {
    // Reuse the shared harbor-core parser rather than a second backend copy.
    let parsed = swormharbor_rank_wasm::parser::parse_stream(swormharbor_rank_wasm::types::Stream {
        name: stream.name.clone(),
        title: stream.description.clone(),
        description: stream.description.clone(),
        ..Default::default()
    });

    StreamMeta {
        quality: stream.quality.clone(),
        resolution: enum_label(&parsed.resolution),
        codec: enum_label(&parsed.codec),
        size_bytes: parsed.size,
        via: Some(stream.via.clone()),
        name: stream.name.clone(),
        description: stream.description.clone(),
    }
}

/// The wire label of a serde-renamed enum variant (`4K`, `HEVC`, …).
fn enum_label<T: serde::Serialize>(value: &T) -> Option<String> {
    serde_json::to_value(value)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
}

fn progress_for(conn: &Connection, media_id: i64) -> AppResult<Option<Progress>> {
    let row = conn
        .query_row(
            "SELECT position_ms, duration_ms, completed FROM playback_state WHERE media_id = ?1",
            [media_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()?;

    Ok(row.map(|(position_ms, duration_ms, completed)| Progress {
        position_ms,
        duration_ms,
        completed: completed != 0,
    }))
}
