//! Artwork enrichment.
//!
//! After a scan, library titles are matched against the configured Stremio
//! `meta` catalogs (Cinemeta and friends are TMDB-backed) to resolve a portrait
//! `poster_url` and a wide `backdrop_url`. Everything is best-effort and
//! non-fatal: a missing addon, a failed match, or a network error simply leaves
//! the columns `NULL`, and the API falls back to the local SVG placeholder.
//!
//! Matches are cached in `artwork_cache` (including *negative* results) so a
//! title is never resolved twice and an unmatched title is not retried on every
//! scan. Network calls are serialised with a small delay to stay well inside
//! upstream rate limits.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use crate::db::{now_ms, Database};
use crate::error::AppResult;
use crate::providers::stremio::{best_match, normalize_title, StremioAddon};
use crate::providers::{load_settings, HttpTransport, ReqwestTransport};

const ENRICH_DELAY: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, PartialEq)]
pub struct Artwork {
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
}

#[derive(Debug, Clone)]
struct Target {
    kind: String,
    id: i64,
    title: String,
    year: Option<i64>,
}

/// Resolve artwork for the whole library using the configured Stremio addons.
pub async fn enrich(db: &Database, http: &reqwest::Client) -> AppResult<usize> {
    let settings = load_settings(db).await;
    if settings.stremio_addons.is_empty() {
        return Ok(0);
    }

    let transport: Arc<dyn HttpTransport> = Arc::new(ReqwestTransport::new(http.clone()));
    // Stream-only addons (Torrentio) cannot answer `catalog`/`meta`, so the
    // configured list is extended with the default Cinemeta fallback.
    let addons: Vec<StremioAddon> = crate::providers::meta_addon_bases(&settings.stremio_addons)
        .iter()
        .map(|base| StremioAddon::new(base.clone(), transport.clone()))
        .collect();

    enrich_with_addons(db, &addons).await
}

/// Enrichment core, separated from configuration so it is testable with a mock
/// [`HttpTransport`].
pub async fn enrich_with_addons(db: &Database, addons: &[StremioAddon]) -> AppResult<usize> {
    if addons.is_empty() {
        return Ok(0);
    }

    let targets = collect_targets(db).await?;
    if targets.is_empty() {
        return Ok(0);
    }

    let mut cache = load_cache(db).await?;
    let catalogs = discover_catalogs(addons, &["movie", "series"]).await;
    let mut enriched = 0usize;

    for target in targets {
        let key = (
            target.kind.clone(),
            normalize_title(&target.title),
            target.year.unwrap_or(0),
        );

        let artwork = if let Some(cached) = cache.get(&key) {
            cached.clone()
        } else {
            let resolved = resolve_with_addons(addons, &catalogs, &target).await;
            store_cache(db, &key, resolved.as_ref()).await?;
            cache.insert(key, resolved.clone());
            tokio::time::sleep(ENRICH_DELAY).await;
            resolved
        };

        if let Some(artwork) = artwork {
            if apply_artwork(db, &target, &artwork).await? {
                enriched += 1;
            }
        }
    }

    Ok(enriched)
}

async fn discover_catalogs(
    addons: &[StremioAddon],
    media_types: &[&str],
) -> HashMap<(usize, String), Option<String>> {
    let mut map = HashMap::new();
    for (index, addon) in addons.iter().enumerate() {
        for media_type in media_types {
            let catalog = addon.search_catalog(media_type).await.ok();
            map.insert((index, (*media_type).to_owned()), catalog);
        }
    }
    map
}

async fn resolve_with_addons(
    addons: &[StremioAddon],
    catalogs: &HashMap<(usize, String), Option<String>>,
    target: &Target,
) -> Option<Artwork> {
    let media_type = if target.kind == "movie" { "movie" } else { "series" };

    for (index, addon) in addons.iter().enumerate() {
        let Some(Some(catalog_id)) = catalogs.get(&(index, media_type.to_owned())) else {
            continue;
        };

        let Ok(results) = addon.search_meta(media_type, catalog_id, &target.title).await else {
            continue;
        };
        let Some(best) = best_match(&results, &target.title, target.year) else {
            continue;
        };

        let detail = addon.meta(media_type, &best.id).await.ok();
        let poster = detail
            .as_ref()
            .and_then(|d| d.poster.clone())
            .or_else(|| best.poster.clone());
        let backdrop = detail
            .as_ref()
            .and_then(|d| d.background.clone())
            .or_else(|| best.background.clone());

        if poster.is_some() || backdrop.is_some() {
            return Some(Artwork {
                poster_url: poster,
                backdrop_url: backdrop,
            });
        }
    }

    None
}

async fn collect_targets(db: &Database) -> AppResult<Vec<Target>> {
    let conn = db.lock().await;
    let mut targets = Vec::new();

    {
        let mut stmt = conn.prepare(
            "SELECT id, title, year FROM series \
             WHERE title <> 'Unknown Series' AND (poster_url IS NULL OR backdrop_url IS NULL)",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Target {
                kind: "series".to_owned(),
                id: r.get(0)?,
                title: r.get(1)?,
                year: r.get(2)?,
            })
        })?;
        for row in rows {
            targets.push(row?);
        }
    }

    {
        let mut stmt = conn.prepare(
            "SELECT id, title, year FROM media_items \
             WHERE kind = 'movie' AND (poster_url IS NULL OR backdrop_url IS NULL)",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Target {
                kind: "movie".to_owned(),
                id: r.get(0)?,
                title: r.get(1)?,
                year: r.get(2)?,
            })
        })?;
        for row in rows {
            targets.push(row?);
        }
    }

    Ok(targets)
}

type CacheKey = (String, String, i64);
type CacheMap = HashMap<CacheKey, Option<Artwork>>;

async fn load_cache(db: &Database) -> AppResult<CacheMap> {
    let conn = db.lock().await;
    let mut stmt = conn
        .prepare("SELECT kind, title_key, year, poster_url, backdrop_url FROM artwork_cache")?;
    let rows = stmt.query_map([], |r| {
        let kind: String = r.get(0)?;
        let title_key: String = r.get(1)?;
        let year: i64 = r.get(2)?;
        let poster: Option<String> = r.get(3)?;
        let backdrop: Option<String> = r.get(4)?;
        Ok(((kind, title_key, year), (poster, backdrop)))
    })?;

    let mut map = CacheMap::new();
    for row in rows {
        let (key, (poster, backdrop)) = row?;
        let artwork = if poster.is_some() || backdrop.is_some() {
            Some(Artwork {
                poster_url: poster,
                backdrop_url: backdrop,
            })
        } else {
            None
        };
        map.insert(key, artwork);
    }
    Ok(map)
}

async fn store_cache(db: &Database, key: &CacheKey, artwork: Option<&Artwork>) -> AppResult<()> {
    let conn = db.lock().await;
    conn.execute(
        "INSERT INTO artwork_cache (kind, title_key, year, poster_url, backdrop_url, cached_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
         ON CONFLICT(kind, title_key, year) DO UPDATE SET \
            poster_url = excluded.poster_url, backdrop_url = excluded.backdrop_url, cached_at = excluded.cached_at",
        rusqlite::params![
            key.0,
            key.1,
            key.2,
            artwork.and_then(|a| a.poster_url.clone()),
            artwork.and_then(|a| a.backdrop_url.clone()),
            now_ms(),
        ],
    )?;
    Ok(())
}

async fn apply_artwork(db: &Database, target: &Target, artwork: &Artwork) -> AppResult<bool> {
    let conn = db.lock().await;
    let changed = match target.kind.as_str() {
        "movie" => conn.execute(
            "UPDATE media_items SET poster_url = ?2, backdrop_url = ?3 WHERE id = ?1",
            rusqlite::params![target.id, artwork.poster_url, artwork.backdrop_url],
        )?,
        _ => conn.execute(
            "UPDATE series SET poster_url = ?2, backdrop_url = ?3 WHERE id = ?1",
            rusqlite::params![target.id, artwork.poster_url, artwork.backdrop_url],
        )?,
    };
    Ok(changed > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use serde_json::{json, Value};

    use crate::providers::{HttpTransport, ProviderError, ProviderResult};

    struct MockTransport;

    #[async_trait]
    impl HttpTransport for MockTransport {
        async fn get_json(&self, url: &str, _token: Option<&str>) -> ProviderResult<Value> {
            if url.ends_with("/manifest.json") {
                return Ok(json!({ "catalogs": [
                    { "type": "movie", "id": "top", "extra": [{ "name": "search" }] },
                    { "type": "series", "id": "top", "extra": [{ "name": "search" }] }
                ] }));
            }
            if url.contains("/catalog/movie/top/search=") {
                return Ok(json!({ "metas": [
                    { "id": "tt1375666", "type": "movie", "name": "Inception", "releaseInfo": "2010" }
                ] }));
            }
            if url.contains("/catalog/series/top/search=") {
                return Ok(json!({ "metas": [
                    { "id": "tt0944947", "type": "series", "name": "Game of Thrones", "releaseInfo": "2011" }
                ] }));
            }
            if url.contains("/meta/movie/tt1375666") {
                return Ok(json!({ "meta": { "id": "tt1375666", "type": "movie", "name": "Inception",
                    "poster": "https://img/inception-p.jpg", "background": "https://img/inception-b.jpg" } }));
            }
            if url.contains("/meta/series/tt0944947") {
                return Ok(json!({ "meta": { "id": "tt0944947", "type": "series", "name": "Game of Thrones",
                    "poster": "https://img/got-p.jpg", "background": "https://img/got-b.jpg" } }));
            }
            Err(ProviderError::NotFound)
        }

        async fn post_json(
            &self,
            _url: &str,
            _token: Option<&str>,
            _body: &Value,
        ) -> ProviderResult<Value> {
            unreachable!()
        }
    }

    async fn seed(db: &Database) {
        let conn = db.lock().await;
        conn.execute(
            "INSERT INTO libraries (id, name, kind, path) VALUES (1, 'Movies', 'movie', '/m')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO series (id, library_id, title, year, added_at, updated_at) \
             VALUES (1, 1, 'Game of Thrones', 2011, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_items (id, library_id, kind, title, file_path, relative_path, \
                mime_type, size_bytes, added_at, updated_at, modified_at) \
             VALUES (1, 1, 'movie', 'Inception', '/m/i.mp4', 'i.mp4', 'video/mp4', 0, 0, 0, 0)",
            [],
        )
        .unwrap();
    }

    #[tokio::test]
    async fn enriches_movies_and_series_and_populates_cache() {
        let db = Database::in_memory().await.unwrap();
        seed(&db).await;

        let transport: Arc<dyn HttpTransport> = Arc::new(MockTransport);
        let addon = StremioAddon::new("https://addon.example", transport);

        let count = enrich_with_addons(&db, &[addon]).await.unwrap();
        assert_eq!(count, 2);

        let conn = db.lock().await;
        let (poster, backdrop): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT poster_url, backdrop_url FROM media_items WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(poster.as_deref(), Some("https://img/inception-p.jpg"));
        assert_eq!(backdrop.as_deref(), Some("https://img/inception-b.jpg"));

        let (sposter, sbackdrop): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT poster_url, backdrop_url FROM series WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(sposter.as_deref(), Some("https://img/got-p.jpg"));
        assert_eq!(sbackdrop.as_deref(), Some("https://img/got-b.jpg"));

        let cached: i64 = conn
            .query_row("SELECT COUNT(*) FROM artwork_cache", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cached, 2);
    }

    #[tokio::test]
    async fn no_addons_is_a_noop() {
        let db = Database::in_memory().await.unwrap();
        seed(&db).await;
        assert_eq!(enrich_with_addons(&db, &[]).await.unwrap(), 0);
    }
}
