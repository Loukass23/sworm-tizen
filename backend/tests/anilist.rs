mod common;

use swormharbor_backend::tracking::{self, AnilistTracker, TrackingProvider};

#[tokio::test]
async fn anilist_status_disconnected_by_default() {
    let harness = common::harness().await;

    let tracker = AnilistTracker::new(reqwest::Client::new(), Some("dummy_client_id".to_owned()));
    let status = tracker.status(&harness.db).await;

    assert_eq!(status["provider"], "anilist");
    assert_eq!(status["label"], "AniList");
    assert_eq!(status["configured"], true);
    assert_eq!(status["connected"], false);
    assert_eq!(status["user"], serde_json::Value::Null);
}

#[tokio::test]
async fn anilist_disconnect_clears_token() {
    let harness = common::harness().await;

    // Seed token
    {
        let conn = harness.db.lock().await;
        conn.execute(
            "INSERT INTO provider_settings (key, value, updated_at) VALUES ('anilist_access_token', 'secret_token', 1000)",
            [],
        ).unwrap();
    }

    assert!(tracking::access_token(&harness.db, "anilist").await.is_some());

    let tracker = AnilistTracker::new(reqwest::Client::new(), None);
    tracker.disconnect(&harness.db).await;

    assert!(tracking::access_token(&harness.db, "anilist").await.is_none());
}

#[tokio::test]
async fn tracking_routes_anime_to_anilist_and_movies_to_simkl() {
    let harness = common::harness().await;

    let state = swormharbor_backend::AppState {
        db: harness.db.clone(),
        config: harness.config.clone(),
        http: reqwest::Client::new(),
        remote: swormharbor_backend::RemoteHub::new(),
    };

    let anime_tracker = tracking::provider_for(&state, "anime", "mal-12345");
    assert_eq!(anime_tracker.id(), "anilist");

    let mal_tracker = tracking::provider_for(&state, "series", "mal-67890");
    assert_eq!(mal_tracker.id(), "anilist");

    let movie_tracker = tracking::provider_for(&state, "movie", "tt0137523");
    assert_eq!(movie_tracker.id(), "simkl");
}
