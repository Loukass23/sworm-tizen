mod common;

use swormharbor_backend::providers::tmdb::{self, TmdbClient};

#[tokio::test]
async fn tmdb_resolves_from_cached_id_map() {
    let harness = common::harness().await;

    // Seed tmdb_id_map
    {
        let conn = harness.db.lock().await;
        conn.execute(
            "INSERT INTO tmdb_id_map (source_id, target_id, updated_at) VALUES ('tt0137523', 'movie:550', 1000)",
            [],
        ).unwrap();
    }

    let client = TmdbClient::new(reqwest::Client::new(), "dummy_key".to_owned(), harness.db.clone());
    let hit = client.find_by_imdb("tt0137523").await;

    assert_eq!(hit, Some(("movie".to_owned(), 550)));
}

#[tokio::test]
async fn tmdb_caches_movie_detail() {
    let harness = common::harness().await;

    // Seed tmdb_cache
    let cached_payload = serde_json::json!({
        "id": 550,
        "title": "Fight Club",
        "vote_average": 8.4,
        "credits": {
            "cast": [
                { "id": 819, "name": "Edward Norton", "character": "The Narrator" },
                { "id": 287, "name": "Brad Pitt", "character": "Tyler Durden" }
            ],
            "crew": [
                { "job": "Director", "name": "David Fincher" }
            ]
        }
    });

    {
        let conn = harness.db.lock().await;
        let now = swormharbor_backend::db::now_ms();
        conn.execute(
            "INSERT INTO tmdb_cache (endpoint, query_key, payload, cached_at) VALUES ('movie', '550', ?1, ?2)",
            rusqlite::params![serde_json::to_string(&cached_payload).unwrap(), now],
        ).unwrap();
    }

    let client = TmdbClient::new(reqwest::Client::new(), "dummy_key".to_owned(), harness.db.clone());
    let detail = client.movie_detail(550).await.expect("cached movie detail");

    assert_eq!(detail["title"], "Fight Club");
    assert_eq!(detail["vote_average"], 8.4);
    assert_eq!(detail["credits"]["cast"][0]["name"], "Edward Norton");
    assert_eq!(detail["credits"]["crew"][0]["name"], "David Fincher");
}

#[tokio::test]
async fn tmdb_key_resolution_prefers_database() {
    let harness = common::harness().await;

    // Initially none
    let key = tmdb::tmdb_key(&harness.db, &harness.config).await;
    assert_eq!(key, None);

    // Save in DB
    {
        let conn = harness.db.lock().await;
        conn.execute(
            "INSERT INTO provider_settings (key, value, updated_at) VALUES ('tmdb_api_key', 'db-secret-key', 1000)",
            [],
        ).unwrap();
    }

    let key_db = tmdb::tmdb_key(&harness.db, &harness.config).await;
    assert_eq!(key_db, Some("db-secret-key".to_owned()));
}
