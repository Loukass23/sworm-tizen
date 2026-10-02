use serde::{Deserialize, Serialize};

/// Top-level library classification (`Movies`, `Series`, `Anime` folders).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LibraryKind {
    Movie,
    Series,
    Anime,
}

impl LibraryKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "movie" => Some(Self::Movie),
            "series" => Some(Self::Series),
            "anime" => Some(Self::Anime),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Movie => "movie",
            Self::Series => "series",
            Self::Anime => "anime",
        }
    }
}

/// Playable item classification: a standalone film or a series episode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Movie,
    Episode,
}

impl MediaKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "movie" => Some(Self::Movie),
            "episode" => Some(Self::Episode),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Movie => "movie",
            Self::Episode => "episode",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Progress {
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub completed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaSummary {
    pub id: i64,
    pub kind: MediaKind,
    pub title: String,
    pub year: Option<i64>,
    pub resolution: Option<String>,
    pub duration_ms: Option<i64>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub series_title: Option<String>,
    pub season_number: Option<i64>,
    pub episode_number: Option<i64>,
    pub added_at: i64,
    pub favorite: bool,
    /// Title-level watched flag (derived from `playback_state.completed`).
    pub watched: bool,
    pub progress: Option<Progress>,
}

/// Diagnostics for the stream the player was handed.
///
/// For a locally-scanned file the equivalent data lives in the top-level
/// `MediaDetail` fields; for a remotely resolved (debrid) stream this carries
/// the parsed release metadata so the OSD can show codec/quality/size/source.
#[derive(Debug, Clone, Serialize)]
pub struct StreamMeta {
    pub quality: Option<String>,
    pub resolution: Option<String>,
    pub codec: Option<String>,
    pub size_bytes: Option<u64>,
    /// Provider that produced the URL (`stremio` for direct, `torbox` after debrid).
    pub via: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaDetail {
    pub id: i64,
    pub kind: MediaKind,
    pub title: String,
    pub year: Option<i64>,
    pub resolution: Option<String>,
    pub duration_ms: Option<i64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub size_bytes: i64,
    pub mime_type: String,
    pub stream_url: String,
    /// Populated only when `stream_url` came from a remote provider.
    pub stream: Option<StreamMeta>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub season_number: Option<i64>,
    pub episode_number: Option<i64>,
    pub series_id: Option<i64>,
    pub series_title: Option<String>,
    pub added_at: i64,
    pub updated_at: i64,
    pub favorite: bool,
    /// Title-level watched flag (derived from `playback_state.completed`).
    pub watched: bool,
    pub resume: Option<Progress>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EpisodeRef {
    pub id: i64,
    pub episode_number: Option<i64>,
    pub title: String,
    pub resolution: Option<String>,
    pub duration_ms: Option<i64>,
    pub favorite: bool,
    /// Whether this episode has been watched (derived from progress).
    pub watched: bool,
    pub progress: Option<Progress>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Season {
    pub number: i64,
    pub episodes: Vec<EpisodeRef>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SeriesDetail {
    pub id: i64,
    pub title: String,
    pub year: Option<i64>,
    pub overview: Option<String>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub seasons: Vec<Season>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryPage {
    pub items: Vec<MediaSummary>,
    pub page: u32,
    pub per_page: u32,
    pub total: i64,
    pub has_more: bool,
}

#[derive(Debug, Deserialize)]
pub struct ProgressInput {
    pub media_id: i64,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub completed: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct FavoriteInput {
    pub favorite: bool,
}

/// Resolve an artwork URL: use the enriched remote URL when present, otherwise
/// fall back to the local SVG placeholder endpoint (`kind` is `poster` or
/// `backdrop`). Never returns an empty string, so clients always have a URL.
pub fn artwork_or_placeholder(existing: Option<String>, base: &str, media_id: i64, kind: &str) -> String {
    existing.unwrap_or_else(|| format!("{base}/api/v1/media/{media_id}/{kind}"))
}

/// Percent-encode a relative POSIX path (`a/b c.mp4` -> `a/b%20c.mp4`) so it
/// can be appended to `/media/` as a safe URL.
pub fn encode_path(rel: &str) -> String {    rel.split('/').map(encode_segment).collect::<Vec<_>>().join("/")
}

fn encode_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}
