//! Non-blocking media scanner + reconciler.
//!
//! `scan` walks the media tree in a `spawn_blocking` task (off the async
//! executor), then reconciles the results against the database with a short
//! series of indexed statements. The periodic re-scan in `main` doubles as the
//! watcher: unchanged files (same size + mtime) are skipped, missing files are
//! removed, and new files are inserted.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use rusqlite::Connection;
use serde::Serialize;

use crate::config::Config;
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::guess;
use crate::models::{LibraryKind, MediaKind};

pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mkv", "webm", "m4v", "mov"];

#[derive(Debug, Serialize)]
pub struct ScanSummary {
    pub libraries: Vec<String>,
    pub added: usize,
    pub updated: usize,
    pub removed: usize,
}

#[derive(Debug, Clone)]
struct DiscoveredFile {
    library_path: PathBuf,
    kind: LibraryKind,
    absolute_path: PathBuf,
    relative_path: String,
    size_bytes: u64,
    modified_at: i64,
    mime_type: String,
    title: String,
    year: Option<i64>,
    resolution: Option<String>,
    series_title: Option<String>,
    season: Option<i64>,
    episode: Option<i64>,
}

/// A row already in the database for the current library, holding the fields
/// needed to decide whether a re-derivation actually changed anything.
#[derive(Debug, Clone)]
struct ExistingRow {
    id: i64,
    size_bytes: i64,
    modified_at: i64,
    title: String,
    series_id: Option<i64>,
    season: Option<i64>,
    episode: Option<i64>,
}

impl ExistingRow {
    /// True when the file is byte-for-byte unchanged *and* the derived
    /// classification matches, so the row can be skipped. Including the derived
    /// fields means a parser improvement is applied on the next scan even when
    /// the media files themselves never change.
    fn matches(&self, file: &DiscoveredFile, series_id: Option<i64>) -> bool {
        self.size_bytes == file.size_bytes as i64
            && self.modified_at == file.modified_at
            && self.title == file.title
            && self.series_id == series_id
            && self.season == file.season
            && self.episode == file.episode
    }
}

#[derive(Debug, Clone)]
struct LibraryDir {
    name: String,
    path: PathBuf,
    kind: LibraryKind,
}

pub fn library_kind_for_dir(name: &str) -> Option<LibraryKind> {
    match name.trim().to_lowercase().as_str() {
        "movies" | "movie" | "films" => Some(LibraryKind::Movie),
        "series" | "tv" | "shows" | "tvshows" | "tv shows" => Some(LibraryKind::Series),
        "anime" => Some(LibraryKind::Anime),
        _ => None,
    }
}

pub async fn scan(db: &Database, config: &Config) -> AppResult<ScanSummary> {
    let media_root = config.media_root.clone();
    let (libraries, files) = tokio::task::spawn_blocking(move || discover(&media_root))
        .await
        .map_err(|e| AppError::Internal(format!("scan task join: {e}")))?
        .map_err(AppError::Internal)?;

    let mut conn = db.lock().await;
    reconcile(&mut conn, &libraries, &files)
}

/// Optional ffprobe-based enrichment for duration / width / height.
pub async fn enrich_with_ffprobe(db: &Database, ffprobe: &str) -> AppResult<usize> {
    use tokio::process::Command;

    let candidates: Vec<(i64, String)> = {
        let conn = db.lock().await;
        let mut stmt =
            conn.prepare("SELECT id, file_path FROM media_items WHERE duration_ms IS NULL")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let mut updated = 0usize;
    for (id, path) in candidates {
        let output = Command::new(ffprobe)
            .args([
                "-v",
                "error",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                &path,
            ])
            .output()
            .await;
        let Ok(output) = output else { continue };
        if !output.status.success() {
            continue;
        }
        let Ok(json) = serde_json::from_slice::<serde_json::Value>(&output.stdout) else {
            continue;
        };

        let duration_ms = json
            .pointer("/format/duration")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<f64>().ok())
            .map(|d| (d * 1000.0) as i64);

        let (width, height) = json
            .pointer("/streams")
            .and_then(|v| v.as_array())
            .and_then(|streams| {
                streams
                    .iter()
                    .find(|s| s.get("codec_type").and_then(|c| c.as_str()) == Some("video"))
            })
            .map(|v| {
                (
                    v.get("width").and_then(|w| w.as_i64()),
                    v.get("height").and_then(|h| h.as_i64()),
                )
            })
            .unwrap_or((None, None));

        if duration_ms.is_none() && width.is_none() {
            continue;
        }

        let conn = db.lock().await;
        conn.execute(
            "UPDATE media_items SET duration_ms = ?2, width = ?3, height = ?4 WHERE id = ?1",
            rusqlite::params![id, duration_ms, width, height],
        )?;
        updated += 1;
    }

    Ok(updated)
}

fn discover(media_root: &Path) -> Result<(Vec<LibraryDir>, Vec<DiscoveredFile>), String> {
    let mut libraries = Vec::new();
    let mut files = Vec::new();
    let entries =
        std::fs::read_dir(media_root).map_err(|e| format!("read media root: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()).map(|s| s.to_owned()) else {
            continue;
        };
        let Some(kind) = library_kind_for_dir(&name) else {
            continue;
        };
        libraries.push(LibraryDir {
            name: name.clone(),
            path: path.clone(),
            kind,
        });
        walk(&path, media_root, kind, &mut files)?;
    }
    Ok((libraries, files))
}

fn walk(
    lib_dir: &Path,
    media_root: &Path,
    kind: LibraryKind,
    out: &mut Vec<DiscoveredFile>,
) -> Result<(), String> {
    let mut stack = vec![lib_dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let entries =
            std::fs::read_dir(&current).map_err(|e| format!("read dir {}: {e}", current.display()))?;
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.is_file() {
                let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
                    continue;
                };
                if VIDEO_EXTENSIONS.contains(&ext.to_lowercase().as_str()) {
                    if let Some(file) = classify(&path, lib_dir, media_root, kind) {
                        out.push(file);
                    }
                }
            }
        }
    }
    Ok(())
}

fn classify(
    path: &Path,
    lib_dir: &Path,
    media_root: &Path,
    kind: LibraryKind,
) -> Option<DiscoveredFile> {
    let meta = std::fs::metadata(path).ok()?;
    let size_bytes = meta.len();
    let modified_at = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let mime_type = mime_guess::from_path(path).first_or_octet_stream().to_string();
    let relative_path = relative_slashes(path, media_root);
    let stem = guess::file_stem(path);

    let base = DiscoveredFile {
        library_path: lib_dir.to_path_buf(),
        kind,
        absolute_path: path.to_path_buf(),
        relative_path,
        size_bytes,
        modified_at,
        mime_type,
        title: String::new(),
        year: None,
        resolution: None,
        series_title: None,
        season: None,
        episode: None,
    };

    match kind {
        LibraryKind::Movie => Some(DiscoveredFile {
            title: guess::clean_title(&stem),
            year: guess::extract_year(&stem),
            resolution: guess::extract_resolution(&stem),
            ..base
        }),
        LibraryKind::Series | LibraryKind::Anime => {
            let parent = path.parent().unwrap_or(lib_dir);
            let parent_name = parent.file_name().and_then(|s| s.to_str()).unwrap_or("");
            let season_from_dir = guess::season_from_dir(parent_name);

            // Title from the containing folder when there is a real series
            // folder (`Series/Show/...`, `Series/Show/Season 1/...`). When the
            // file sits flat in the library (`Series/Show S01E01.mp4`) or the
            // season folder is the top level (`Series/Season 1/Show S01E01.mp4`),
            // fall back to the filename so we do not mislabel it with the
            // library folder name.
            let dir_title = series_dir_title(parent, lib_dir, season_from_dir);
            let series_title = dir_title
                .or_else(|| guess::series_title_from_stem(&stem))
                .unwrap_or_else(|| "Unknown Series".to_owned());

            let (season, episode) = match guess::parse_episode(&stem) {
                Some((s, e)) => {
                    let season = if s == 0 { season_from_dir.unwrap_or(1) } else { s };
                    (Some(season), Some(e))
                }
                None => (season_from_dir, None),
            };

            let title = episode
                .map(|e| format!("Episode {e}"))
                .unwrap_or_else(|| {
                    let cleaned = guess::clean_title(&stem);
                    if cleaned.is_empty() {
                        stem.clone()
                    } else {
                        cleaned
                    }
                });

            Some(DiscoveredFile {
                title,
                year: guess::extract_year(&stem),
                resolution: guess::extract_resolution(&stem),
                series_title: Some(series_title),
                season,
                episode,
                ..base
            })
        }
    }
}

/// Derive a series title from the directory layout, or `None` when the file's
/// ancestors do not name the series (flat library, or a bare `Season N` folder
/// directly under the library root). In those cases the caller falls back to
/// the filename.
fn series_dir_title(parent: &Path, lib_dir: &Path, season_from_dir: Option<i64>) -> Option<String> {
    if parent == lib_dir {
        return None;
    }

    let candidate = if season_from_dir.is_some() {
        match parent.parent() {
            Some(show_dir) if show_dir != lib_dir => show_dir,
            _ => return None,
        }
    } else {
        parent
    };

    candidate
        .file_name()
        .and_then(|s| s.to_str())
        .map(guess::clean_title)
        .filter(|t| !t.is_empty())
}

fn relative_slashes(path: &Path, root: &Path) -> String {
    path.strip_prefix(root)
        .map(|p| {
            p.components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_else(|_| {
            path.file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default()
        })
}

fn reconcile(
    conn: &mut Connection,
    libraries: &[LibraryDir],
    files: &[DiscoveredFile],
) -> AppResult<ScanSummary> {
    let now = crate::db::now_ms();

    let mut by_lib: HashMap<PathBuf, Vec<&DiscoveredFile>> = HashMap::new();
    for f in files {
        by_lib.entry(f.library_path.clone()).or_default().push(f);
    }

    let mut summary = ScanSummary {
        libraries: Vec::new(),
        added: 0,
        updated: 0,
        removed: 0,
    };
    let mut seen: HashSet<PathBuf> = HashSet::new();

    for lib in libraries {
        seen.insert(lib.path.clone());
        let lib_id = upsert_library(conn, &lib.name, lib.kind, &lib.path.to_string_lossy())?;
        summary.libraries.push(lib.name.clone());

        // Existing rows for this library, keyed by absolute file path.
        let mut existing: HashMap<String, ExistingRow> = HashMap::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, file_path, size_bytes, modified_at, title, series_id, \
                        season_number, episode_number \
                 FROM media_items WHERE library_id = ?1",
            )?;
            let rows = stmt.query_map([lib_id], |r| {
                Ok((
                    r.get::<_, String>(1)?,
                    ExistingRow {
                        id: r.get(0)?,
                        size_bytes: r.get(2)?,
                        modified_at: r.get(3)?,
                        title: r.get(4)?,
                        series_id: r.get(5)?,
                        season: r.get(6)?,
                        episode: r.get(7)?,
                    },
                ))
            })?;
            for row in rows {
                let (fp, row) = row?;
                existing.insert(fp, row);
            }
        }

        if let Some(group) = by_lib.get(&lib.path) {
            for file in group {
                let fp = file.absolute_path.to_string_lossy().into_owned();

                let series_id = match file.series_title.as_deref() {
                    Some(title) => Some(upsert_series(conn, lib_id, title, file.year, now)?),
                    None => None,
                };

                let media_kind = match file.kind {
                    LibraryKind::Movie => MediaKind::Movie,
                    _ => MediaKind::Episode,
                };

                if let Some(existing) = existing.remove(&fp) {
                    if existing.matches(file, series_id) {
                        continue;
                    }
                    conn.execute(
                        "UPDATE media_items SET title = ?2, relative_path = ?3, mime_type = ?4, size_bytes = ?5, resolution = ?6, year = ?7, season_number = ?8, episode_number = ?9, series_id = ?10, updated_at = ?11, modified_at = ?12 WHERE id = ?1",
                        rusqlite::params![
                            existing.id,
                            file.title,
                            file.relative_path,
                            file.mime_type,
                            file.size_bytes as i64,
                            file.resolution,
                            file.year,
                            file.season,
                            file.episode,
                            series_id,
                            now,
                            file.modified_at
                        ],
                    )?;
                    summary.updated += 1;
                } else {
                    conn.execute(
                        "INSERT INTO media_items (library_id, kind, title, file_path, relative_path, mime_type, size_bytes, resolution, year, season_number, episode_number, series_id, added_at, updated_at, modified_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                        rusqlite::params![
                            lib_id,
                            media_kind.as_str(),
                            file.title,
                            fp,
                            file.relative_path,
                            file.mime_type,
                            file.size_bytes as i64,
                            file.resolution,
                            file.year,
                            file.season,
                            file.episode,
                            series_id,
                            now,
                            now,
                            file.modified_at
                        ],
                    )?;
                    summary.added += 1;
                }
            }
        }

        // Anything still present in `existing` no longer exists on disk.
        for row in existing.values() {
            conn.execute("DELETE FROM media_items WHERE id = ?1", [row.id])?;
            summary.removed += 1;
        }
    }

    // Libraries that exist in the database but whose folder vanished from disk.
    let db_libraries: Vec<(i64, String)> = {
        let mut stmt = conn.prepare("SELECT id, path FROM libraries")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for (id, path) in db_libraries {
        if !seen.contains(Path::new(&path)) {
            let removed = conn.execute("DELETE FROM media_items WHERE library_id = ?1", [id])?;
            summary.removed += removed;
            conn.execute("DELETE FROM libraries WHERE id = ?1", [id])?;
        }
    }

    conn.execute(
        "DELETE FROM series WHERE id NOT IN (SELECT series_id FROM media_items WHERE series_id IS NOT NULL)",
        [],
    )?;

    Ok(summary)
}

fn upsert_library(conn: &Connection, name: &str, kind: LibraryKind, path: &str) -> AppResult<i64> {
    conn.execute(
        "INSERT INTO libraries (name, kind, path) VALUES (?1, ?2, ?3) ON CONFLICT(path) DO UPDATE SET name = excluded.name, kind = excluded.kind",
        rusqlite::params![name, kind.as_str(), path],
    )?;
    let id = conn.query_row("SELECT id FROM libraries WHERE path = ?1", [path], |r| r.get(0))?;
    Ok(id)
}

fn upsert_series(
    conn: &Connection,
    lib_id: i64,
    title: &str,
    year: Option<i64>,
    now: i64,
) -> AppResult<i64> {
    conn.execute(
        "INSERT INTO series (library_id, title, year, added_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(library_id, title) DO UPDATE SET year = excluded.year, updated_at = excluded.updated_at",
        rusqlite::params![lib_id, title, year, now, now],
    )?;
    let id = conn.query_row(
        "SELECT id FROM series WHERE library_id = ?1 AND title = ?2",
        rusqlite::params![lib_id, title],
        |r| r.get(0),
    )?;
    Ok(id)
}
