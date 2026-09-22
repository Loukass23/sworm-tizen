use std::sync::Arc;

use axum::extract::State;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::providers::{
    self, DebridProvider, Provider, Resolver, ReqwestTransport, StremioAddon, TorBox,
};
use crate::AppState;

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

    let debrid: Arc<dyn DebridProvider> = match settings.torbox_api_key {
        Some(key) => Arc::new(TorBox::new(key, transport.clone())),
        None => Arc::new(NoopDebrid),
    };

    let resolver = Resolver::new(sources, debrid);
    let streams = resolver
        .resolve(&request.target_id, &request.media_type)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;

    Ok(Json(json!({ "streams": streams })))
}

/// Placeholder debrid used when no API key is configured; torrent entries are
/// silently skipped by the resolver.
struct NoopDebrid;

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
