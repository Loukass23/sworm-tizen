use std::sync::Arc;

use swormharbor_backend::{app, artwork, config::Config, db::Database, remote::RemoteHub, scanner, AppState};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let config = Config::from_env();
    let db = Database::open(&config.db_path)
        .await
        .expect("failed to open database");

    let http = reqwest::Client::new();
    let state = AppState {
        db: db.clone(),
        config: Arc::new(config.clone()),
        http: http.clone(),
        remote: RemoteHub::new(),
    };

    // Initial scan in the background so the server binds immediately.
    tokio::spawn({
        let db = db.clone();
        let config = config.clone();
        let http = http.clone();
        async move {
            match scanner::scan(&db, &config).await {
                Ok(summary) => tracing::info!("initial scan complete: {summary:?}"),
                Err(e) => tracing::warn!("initial scan failed: {e}"),
            }
            if let Some(ffprobe) = config.ffprobe.as_deref() {
                match scanner::enrich_with_ffprobe(&db, ffprobe).await {
                    Ok(n) => tracing::info!("ffprobe enrichment updated {n} items"),
                    Err(e) => tracing::warn!("ffprobe enrichment failed: {e}"),
                }
            }
            match artwork::enrich(&db, &http).await {
                Ok(n) => tracing::info!("artwork enrichment updated {n} items"),
                Err(e) => tracing::warn!("artwork enrichment failed: {e}"),
            }
        }
    });

    // Periodic re-scan doubles as the filesystem watcher.
    tokio::spawn({
        let db = db.clone();
        let config = config.clone();
        let http = http.clone();
        async move {
            let mut ticker = tokio::time::interval(config.rescan_interval);
            ticker.tick().await; // skip the immediate first tick
            loop {
                ticker.tick().await;
                match scanner::scan(&db, &config).await {
                    Ok(summary) if summary.added > 0 || summary.updated > 0 => {
                        if let Err(e) = artwork::enrich(&db, &http).await {
                            tracing::warn!("artwork enrichment failed: {e}");
                        }
                    }
                    Ok(_) => {}
                    Err(e) => tracing::warn!("rescan failed: {e}"),
                }
            }
        }
    });

    let listener = tokio::net::TcpListener::bind(&config.bind)
        .await
        .expect("failed to bind listener");

    tracing::info!("swormharbor backend listening on {}", config.bind);
    axum::serve(listener, app(state)).await.expect("server error");
}
