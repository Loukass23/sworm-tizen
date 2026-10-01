use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::Json;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::db::now_ms;
use crate::error::{AppError, AppResult};
use crate::providers::{
    self, DebridProvider, Provider, ProviderError, ReqwestTransport, ResolvedStream, Resolver,
    StremioAddon, TorBox,
};
use crate::AppState;

/// Debrid links are temporary; refresh them well before they expire.
const STREAM_CACHE_TTL: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Deserialize)]
pub struct ResolveRequest {
    pub target_id: String,
    pub media_type: String,
}

/// Resolve a media target into direct stream URLs by running the provider
/// pipeline (Stremio addons, then TorBox debrid for torrent results).
pub async fn resolve(
    State(state): State<AppState>,
    Json(request): Json<ResolveRequest>,
) -> AppResult<Json<Value>> {
    let settings = providers::load_settings(&state.db).await;

    if settings.stremio_addons.is_empty() {
        return Err(AppError::BadRequest(
            "no stream addons configured (set STREMIO_ADDONS)".to_owned(),
        ));
    }

    let transport = Arc::new(ReqwestTransport::new(state.http.clone()));

    let mut sources: Vec<Arc<dyn Provider>> = Vec::with_capacity(settings.stremio_addons.len());
    for base in &settings.stremio_addons {
        sources.push(Arc::new(StremioAddon::new(base.clone(), transport.clone())));
    }

    let debrid: Arc<dyn DebridProvider> = match settings.torbox_api_key.filter(|k| !k.is_empty()) {
        Some(key) => Arc::new(TorBox::new(key, transport.clone())),
        None => Arc::new(NoopDebrid),
    };

    let resolver = Resolver::new(sources, debrid);
    let streams = resolver
        .resolve(&request.target_id, &request.media_type)
        .await
        .map_err(map_provider_error)?;

    Ok(Json(json!({ "streams": streams })))
}

#[derive(Deserialize)]
pub struct CandidatesRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub year: Option<i64>,
    pub media_type: String,
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub episode: Option<i64>,
    #[serde(default)]
    pub imdb_id: Option<String>,
}

/// `POST /api/v1/streams/candidates` — the ranked candidate list for a target.
///
/// Unlike [`resolve`], which returns the single best pick, this returns every
/// playable candidate (best-first) so the client can present a stream picker.
pub async fn candidates(
    State(state): State<AppState>,
    Json(request): Json<CandidatesRequest>,
) -> AppResult<Json<Value>> {
    let title = request
        .title
        .clone()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| request.imdb_id.clone())
        .unwrap_or_default();
    let target = StreamTarget {
        title,
        year: request.year,
        media_type: request.media_type,
        season: request.season,
        episode: request.episode,
        imdb_id: request.imdb_id,
    };
    let streams = resolve_stream_candidates(&state, &target).await;
    Ok(Json(json!({ "streams": streams })))
}

/// Resolve every playable candidate for a target (best-first), best-effort.
pub async fn resolve_stream_candidates(
    state: &AppState,
    target: &StreamTarget,
) -> Vec<ResolvedStream> {
    let settings = providers::load_settings(&state.db).await;
    if settings.stremio_addons.is_empty() {
        return Vec::new();
    }

    let transport = Arc::new(ReqwestTransport::new(state.http.clone()));
    let stream_addons = build_addons(&settings.stremio_addons, transport.clone());
    let meta_addons =
        build_addons(&providers::meta_addon_bases(&settings.stremio_addons), transport.clone());

    let imdb = match target.imdb_id.clone().filter(|id| !id.is_empty()) {
        Some(id) => id,
        None => match providers::lookup_imdb_id(
            &meta_addons,
            &target.media_type,
            &target.title,
            target.year,
        )
        .await
        {
            Some(id) => id,
            None => return Vec::new(),
        },
    };

    let target_id = providers::build_target_id(
        &imdb,
        &target.media_type,
        target.season,
        target.episode,
    );

    let debrid: Arc<dyn DebridProvider> = match settings.torbox_api_key.filter(|k| !k.is_empty()) {
        Some(key) => Arc::new(TorBox::new(key, transport.clone())),
        None => Arc::new(NoopDebrid),
    };

    let trust_opts = providers::trust_options(
        &target.media_type,
        Some(target.title.as_str()),
        target.year,
        target.season,
        target.episode,
    );
    let score_opts = providers::score_options(providers::debrid_slugs(debrid.id()));
    providers::resolve_candidates_with_trust(
        &stream_addons,
        debrid,
        &target_id,
        &target.media_type,
        &trust_opts,
        &score_opts,
    )
    .await
}

/// Map a provider failure onto an HTTP response. A torrent that is not ready in
/// time becomes `504 Gateway Timeout` (the caller may retry); everything else
/// upstream becomes `502 Bad Gateway`.
pub(crate) fn map_provider_error(error: ProviderError) -> AppError {
    match error {
        ProviderError::Unavailable(message) => AppError::GatewayTimeout(message),
        ProviderError::NotFound => AppError::NotFound,
        ProviderError::Http(message)
        | ProviderError::Parse(message)
        | ProviderError::Config(message)
        | ProviderError::Debrid(message) => AppError::BadGateway(message),
    }
}

/// A library item to resolve a playable stream for. Kept free of `MediaDetail`
/// so it can be built while the database lock is released.
pub struct StreamTarget {
    pub title: String,
    pub year: Option<i64>,
    /// `movie` or `series`.
    pub media_type: String,
    pub season: Option<i64>,
    pub episode: Option<i64>,
    pub imdb_id: Option<String>,
}

/// Resolve an external, playable stream for a media item.
///
/// Returns `None` (rather than erroring) whenever resolution is not possible —
/// no addons configured, no metadata match, or an upstream failure — so the
/// caller can fall back to the local file. The full [`ResolvedStream`] is
/// returned (not just the URL) so the caller can surface its diagnostics.
pub async fn resolve_stream_url(
    state: &AppState,
    target: &StreamTarget,
) -> Option<ResolvedStream> {
    let settings = providers::load_settings(&state.db).await;
    if settings.stremio_addons.is_empty() {
        return None;
    }

    let transport = Arc::new(ReqwestTransport::new(state.http.clone()));

    // Stream addons are exactly what the user configured; metadata lookups add
    // a built-in Cinemeta fallback because stream addons are often stream-only.
    let stream_addons = build_addons(&settings.stremio_addons, transport.clone());
    let meta_addons =
        build_addons(&providers::meta_addon_bases(&settings.stremio_addons), transport.clone());

    let imdb = match target.imdb_id.clone().filter(|id| !id.is_empty()) {
        Some(id) => id,
        None => {
            providers::lookup_imdb_id(
                &meta_addons,
                &target.media_type,
                &target.title,
                target.year,
            )
            .await?
        }
    };

    let target_id = providers::build_target_id(
        &imdb,
        &target.media_type,
        target.season,
        target.episode,
    );

    if let Some(cached) = cached_url(state, &target_id).await {
        return Some(cached);
    }

    let debrid: Arc<dyn DebridProvider> = match settings.torbox_api_key.filter(|k| !k.is_empty()) {
        Some(key) => Arc::new(TorBox::new(key, transport.clone())),
        None => Arc::new(NoopDebrid),
    };

    let trust_opts = providers::trust_options(
        &target.media_type,
        Some(target.title.as_str()),
        target.year,
        target.season,
        target.episode,
    );
    let score_opts = providers::score_options(providers::debrid_slugs(debrid.id()));
    let resolved = providers::resolve_target_with_trust(
        &stream_addons,
        debrid,
        &target_id,
        &target.media_type,
        &trust_opts,
        &score_opts,
    )
    .await?;

    store_cache(state, &target_id, &target.media_type, &resolved).await;
    Some(resolved)
}

fn build_addons(bases: &[String], transport: Arc<ReqwestTransport>) -> Vec<StremioAddon> {
    bases
        .iter()
        .map(|base| StremioAddon::new(base.clone(), transport.clone()))
        .collect()
}

async fn cached_url(state: &AppState, target_id: &str) -> Option<ResolvedStream> {
    let conn = state.db.lock().await;
    let row = conn
        .query_row(
            "SELECT url, via, quality, name, description, cached_at FROM stream_cache \
             WHERE target_id = ?1",
            [target_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten()?;

    let (url, via, quality, name, description, cached_at) = row;
    let ttl_ms = STREAM_CACHE_TTL.as_millis() as i64;
    if now_ms() - cached_at < ttl_ms {
        Some(ResolvedStream {
            url,
            name,
            description,
            quality,
            via: via.unwrap_or_else(|| "cache".to_owned()),
        })
    } else {
        None
    }
}

async fn store_cache(
    state: &AppState,
    target_id: &str,
    media_type: &str,
    stream: &providers::ResolvedStream,
) {
    let conn = state.db.lock().await;
    let _ = conn.execute(
        "INSERT INTO stream_cache (target_id, media_type, url, via, quality, name, description, cached_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) \
         ON CONFLICT(target_id) DO UPDATE SET \
            media_type = excluded.media_type, url = excluded.url, via = excluded.via, \
            quality = excluded.quality, name = excluded.name, \
            description = excluded.description, cached_at = excluded.cached_at",
        rusqlite::params![
            target_id,
            media_type,
            stream.url,
            stream.via,
            stream.quality,
            stream.name,
            stream.description,
            now_ms(),
        ],
    );
}

/// Placeholder debrid used when no API key is configured; torrent entries are
/// silently skipped by the resolver.
pub(crate) struct NoopDebrid;

#[async_trait::async_trait]
impl DebridProvider for NoopDebrid {
    fn id(&self) -> &'static str {
        "none"
    }

    async fn resolve(
        &self,
        _entry: &crate::providers::StreamEntry,
    ) -> crate::providers::ProviderResult<String> {
        Err(crate::providers::ProviderError::Config(
            "no debrid provider configured".to_owned(),
        ))
    }
}


