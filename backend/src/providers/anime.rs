//! Anime metadata resolver (Jikan / MyAnimeList REST) + episode-numbering
//! normalisation + SQLite-backed cache.
//!
//! Jikan is used because it is a plain unauthenticated REST API, which keeps
//! the resolver trivial to mock and avoids the rate-limit/auth surface of
//! AniList's GraphQL endpoint. Results are cached in `anime_cache` to stay
//! well under upstream rate limits.

use std::sync::Arc;

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::Database;

use super::{HttpTransport, ProviderError, ProviderResult};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AnimeMetadata {
    pub source: String,
    pub external_id: String,
    pub title: String,
    pub synopsis: Option<String>,
    pub poster_url: Option<String>,
    pub episodes: Option<i64>,
    pub status: Option<String>,
    pub year: Option<i64>,
}

pub struct AnimeResolver {
    transport: Arc<dyn HttpTransport>,
    base_url: String,
}

impl AnimeResolver {
    pub fn new(transport: Arc<dyn HttpTransport>) -> Self {
        Self {
            transport,
            base_url: "https://api.jikan.moe/v4".to_owned(),
        }
    }

    pub async fn search(&self, query: &str) -> ProviderResult<Vec<AnimeMetadata>> {
        let url = format!("{}/anime?q={}&limit=5", self.base_url, encode_query(query));
        let json = self.transport.get_json(&url, None).await?;
        parse_search_response(&json)
    }

    /// Ranked anime rails from Jikan. `query` is a raw, trusted query fragment
    /// (e.g. `filter=airing`, `filter=bypopularity`, `type=movie`); an empty
    /// query yields Jikan's plain top list.
    pub async fn top(&self, query: &str, limit: u32) -> ProviderResult<Vec<AnimeMetadata>> {
        let url = if query.is_empty() {
            format!("{}/top/anime?limit={}", self.base_url, limit)
        } else {
            format!("{}/top/anime?{}&limit={}", self.base_url, query, limit)
        };
        let json = self.transport.get_json(&url, None).await?;
        parse_search_response(&json)
    }

    pub async fn details(&self, mal_id: &str) -> ProviderResult<AnimeMetadata> {
        let url = format!("{}/anime/{}", self.base_url, mal_id);
        let json = self.transport.get_json(&url, None).await?;
        parse_anime(&json)
    }
}

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

fn parse_search_response(json: &Value) -> ProviderResult<Vec<AnimeMetadata>> {
    let data = json
        .get("data")
        .and_then(|d| d.as_array())
        .ok_or_else(|| ProviderError::Parse("missing `data` array".to_owned()))?;

    data.iter().map(parse_anime_object).collect()
}

fn parse_anime(json: &Value) -> ProviderResult<AnimeMetadata> {
    parse_anime_object(json.get("data").unwrap_or(json))
}

fn parse_anime_object(obj: &Value) -> ProviderResult<AnimeMetadata> {
    let external_id = obj
        .get("mal_id")
        .and_then(|v| v.as_i64())
        .map(|v| v.to_string())
        .ok_or_else(|| ProviderError::Parse("missing `mal_id`".to_owned()))?;

    let title = obj
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_owned();

    let synopsis = obj.get("synopsis").and_then(|v| v.as_str()).map(str::to_owned);
    let poster_url = obj
        .pointer("/images/jpg/image_url")
        .and_then(|v| v.as_str())
        .or_else(|| obj.pointer("/images/jpg/large_image_url").and_then(|v| v.as_str()))
        .map(str::to_owned);
    let episodes = obj.get("episodes").and_then(|v| v.as_i64());
    let status = obj.get("status").and_then(|v| v.as_str()).map(str::to_owned);
    let year = obj.get("year").and_then(|v| v.as_i64());

    Ok(AnimeMetadata {
        source: "jikan".to_owned(),
        external_id,
        title,
        synopsis,
        poster_url,
        episodes,
        status,
        year,
    })
}

// ---------------------------------------------------------------------------
// Episode numbering normalisation
//
// Anime trackers often use absolute numbering ("Episode 105") while TV UIs use
// season-relative numbering ("Season 4, Episode 15"). Converting between the
// two requires the number of episodes per season; that layout is provided by
// the metadata source or a module override (neither Jikan nor AniList exposes
// it directly, so it is stored in `anime_episode_map` / passed in explicitly).
// ---------------------------------------------------------------------------

/// Convert an absolute episode number into `(season, episode)`.
///
/// `season_lengths` is the episode count of each season, in order.
pub fn absolute_to_season_episode(absolute: u32, season_lengths: &[u32]) -> Option<(u32, u32)> {
    if absolute == 0 {
        return None;
    }
    let mut remaining = absolute;
    for (index, &length) in season_lengths.iter().enumerate() {
        if remaining <= length {
            return Some((index as u32 + 1, remaining));
        }
        remaining -= length;
    }
    None
}

/// Convert a `(season, episode)` pair into an absolute episode number.
pub fn season_episode_to_absolute(season: u32, episode: u32, season_lengths: &[u32]) -> Option<u32> {
    if season == 0 || episode == 0 {
        return None;
    }
    let mut base = 0u32;
    for index in 0..(season - 1) as usize {
        base += *season_lengths.get(index)?;
    }
    let length = *season_lengths.get((season - 1) as usize)?;
    if episode <= length {
        Some(base + episode)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// SQLite cache
// ---------------------------------------------------------------------------

pub struct MetadataCache {
    db: Database,
}

impl MetadataCache {
    pub fn new(db: Database) -> Self {
        Self { db }
    }

    pub async fn get(&self, source: &str, external_id: &str) -> Option<AnimeMetadata> {
        let conn = self.db.lock().await;
        conn.query_row(
            "SELECT title, synopsis, poster_url, episodes, status, year \
             FROM anime_cache WHERE source = ?1 AND external_id = ?2",
            rusqlite::params![source, external_id],
            |r| {
                Ok(AnimeMetadata {
                    source: source.to_owned(),
                    external_id: external_id.to_owned(),
                    title: r.get(0)?,
                    synopsis: r.get(1)?,
                    poster_url: r.get(2)?,
                    episodes: r.get(3)?,
                    status: r.get(4)?,
                    year: r.get(5)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub async fn put(&self, meta: &AnimeMetadata) -> crate::error::AppResult<()> {
        let conn = self.db.lock().await;
        conn.execute(
            "INSERT INTO anime_cache (source, external_id, title, synopsis, poster_url, episodes, status, year, cached_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
             ON CONFLICT(source, external_id) DO UPDATE SET \
                title = excluded.title, synopsis = excluded.synopsis, poster_url = excluded.poster_url, \
                episodes = excluded.episodes, status = excluded.status, year = excluded.year, \
                cached_at = excluded.cached_at",
            rusqlite::params![
                meta.source,
                meta.external_id,
                meta.title,
                meta.synopsis,
                meta.poster_url,
                meta.episodes,
                meta.status,
                meta.year,
                crate::db::now_ms()
            ],
        )?;
        Ok(())
    }
}

fn encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_top_anime_list() {
        let json = serde_json::json!({
            "data": [
                {
                    "mal_id": 5114,
                    "title": "Fullmetal Alchemist: Brotherhood",
                    "synopsis": "Two brothers search for the Philosopher's Stone.",
                    "images": { "jpg": { "image_url": "https://cdn/p.jpg" } },
                    "episodes": 64,
                    "status": "Finished Airing",
                    "year": 2009
                }
            ]
        });

        let items = parse_search_response(&json).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].external_id, "5114");
        assert_eq!(items[0].title, "Fullmetal Alchemist: Brotherhood");
        assert_eq!(items[0].poster_url.as_deref(), Some("https://cdn/p.jpg"));
        assert_eq!(items[0].episodes, Some(64));
        assert_eq!(items[0].year, Some(2009));
    }

    #[test]
    fn absolute_to_season_episode_converts() {
        // 3 seasons: 12, 24, 24 episodes.
        let lengths = [12u32, 24, 24];

        assert_eq!(absolute_to_season_episode(1, &lengths), Some((1, 1)));
        assert_eq!(absolute_to_season_episode(12, &lengths), Some((1, 12)));
        assert_eq!(absolute_to_season_episode(13, &lengths), Some((2, 1)));
        assert_eq!(absolute_to_season_episode(36, &lengths), Some((2, 24)));
        assert_eq!(absolute_to_season_episode(37, &lengths), Some((3, 1)));
        assert_eq!(absolute_to_season_episode(60, &lengths), Some((3, 24)));
        assert_eq!(absolute_to_season_episode(61, &lengths), None);
        assert_eq!(absolute_to_season_episode(0, &lengths), None);
    }

    #[test]
    fn season_episode_to_absolute_inverts() {
        let lengths = [12u32, 24, 24];

        assert_eq!(season_episode_to_absolute(1, 1, &lengths), Some(1));
        assert_eq!(season_episode_to_absolute(2, 1, &lengths), Some(13));
        assert_eq!(season_episode_to_absolute(3, 15, &lengths), Some(12 + 24 + 15));
        assert_eq!(season_episode_to_absolute(3, 25, &lengths), None);
        assert_eq!(season_episode_to_absolute(4, 1, &lengths), None);
        assert_eq!(season_episode_to_absolute(0, 1, &lengths), None);
    }

    #[test]
    fn round_trip() {
        let lengths = [10u32, 12, 13, 22];
        for absolute in 1..=57u32 {
            let (season, episode) = absolute_to_season_episode(absolute, &lengths).unwrap();
            assert_eq!(
                season_episode_to_absolute(season, episode, &lengths),
                Some(absolute)
            );
        }
    }

    #[tokio::test]
    async fn metadata_cache_round_trips() {
        let db = Database::in_memory().await.unwrap();
        let cache = MetadataCache::new(db);

        let meta = AnimeMetadata {
            source: "jikan".to_owned(),
            external_id: "1".to_owned(),
            title: "Cowboy Bebop".to_owned(),
            synopsis: Some("See you space cowboy.".to_owned()),
            poster_url: Some("https://cdn.example/poster.jpg".to_owned()),
            episodes: Some(26),
            status: Some("Finished Airing".to_owned()),
            year: Some(1998),
        };

        assert!(cache.get("jikan", "1").await.is_none());
        cache.put(&meta).await.unwrap();
        let cached = cache.get("jikan", "1").await.unwrap();
        assert_eq!(cached, meta);
    }
}
