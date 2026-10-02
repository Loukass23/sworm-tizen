//! AniList (https://anilist.co) tracking provider.
//!
//! Synchronizes anime watch state, scrobbles, and planning lists via AniList's GraphQL API.
//! Access tokens can be imported from Harbor backup or set via provider_settings.

use async_trait::async_trait;
use serde_json::{json, Value};

use super::{access_token, Scrobble, TrackingProvider, WatchItem};
use crate::db::Database;

const ANILIST_GRAPHQL_ENDPOINT: &str = "https://graphql.anilist.co";

#[derive(Clone)]
pub struct AnilistTracker {
    http: reqwest::Client,
    client_id: Option<String>,
    endpoint: String,
}

impl AnilistTracker {
    pub fn new(http: reqwest::Client, client_id: Option<String>) -> Self {
        Self {
            http,
            client_id,
            endpoint: ANILIST_GRAPHQL_ENDPOINT.to_owned(),
        }
    }

    #[cfg(test)]
    pub fn with_endpoint(http: reqwest::Client, client_id: Option<String>, endpoint: &str) -> Self {
        Self {
            http,
            client_id,
            endpoint: endpoint.to_owned(),
        }
    }

    async fn execute_graphql(&self, token: Option<&str>, query: &str, variables: Value) -> Result<Value, String> {
        let mut request = self.http.post(&self.endpoint).json(&json!({
            "query": query,
            "variables": variables,
        }));

        if let Some(tok) = token {
            request = request.bearer_auth(tok);
        }

        let response = request
            .send()
            .await
            .map_err(|e| format!("anilist request failed: {e}"))?;

        if !response.status().is_success() {
            return Err(format!("anilist returned status {}", response.status()));
        }

        let body: Value = response
            .json()
            .await
            .map_err(|e| format!("parse anilist json: {e}"))?;

        if let Some(errors) = body.get("errors") {
            return Err(format!("anilist graphql error: {errors}"));
        }

        Ok(body.get("data").cloned().unwrap_or(Value::Null))
    }
}

#[async_trait]
impl TrackingProvider for AnilistTracker {
    fn id(&self) -> &'static str {
        "anilist"
    }

    fn label(&self) -> String {
        "AniList".to_owned()
    }

    fn configured(&self) -> bool {
        self.client_id.is_some()
    }

    async fn status(&self, db: &Database) -> Value {
        let token = access_token(db, self.id()).await;
        if token.is_none() {
            return json!({
                "provider": self.id(),
                "label": self.label(),
                "configured": self.configured(),
                "connected": false,
                "user": null,
            });
        }

        let tok = token.unwrap();
        let query = "query { Viewer { id name avatar { medium } } }";
        let res = self.execute_graphql(Some(&tok), query, json!({})).await;

        match res {
            Ok(data) => {
                let user_name = data
                    .get("Viewer")
                    .and_then(|v| v.get("name"))
                    .and_then(|n| n.as_str());
                json!({
                    "provider": self.id(),
                    "label": self.label(),
                    "configured": true,
                    "connected": true,
                    "user": user_name,
                })
            }
            Err(_) => json!({
                "provider": self.id(),
                "label": self.label(),
                "configured": true,
                "connected": false,
                "user": null,
            }),
        }
    }

    async fn connect(&self, _db: &Database) -> Result<Value, String> {
        let client_id = self
            .client_id
            .as_deref()
            .ok_or_else(|| "anilist client id not configured".to_owned())?;

        let url = format!(
            "https://anilist.co/api/v2/oauth/authorize?client_id={}&response_type=token",
            client_id
        );

        Ok(json!({
            "user_code": "Authorize in browser",
            "verification_url": url,
            "expires_in": 1800,
            "interval": 5,
        }))
    }

    async fn poll(&self, db: &Database) -> Result<bool, String> {
        let token = access_token(db, self.id()).await;
        Ok(token.is_some())
    }

    async fn disconnect(&self, db: &Database) {
        let conn = db.lock().await;
        let _ = conn.execute(
            "DELETE FROM provider_settings WHERE key = ?1",
            ["anilist_access_token"],
        );
    }

    async fn scrobble(&self, db: &Database, scrobble: &Scrobble) -> Result<(), String> {
        let token = access_token(db, self.id())
            .await
            .ok_or_else(|| "anilist not connected".to_owned())?;

        let episode = scrobble.episode.unwrap_or(1);
        let status = if scrobble.progress >= 0.90 {
            "COMPLETED"
        } else {
            "CURRENT"
        };

        // If imdb_id starts with "mal-", we can query Anilist for media with idMal
        let mal_id_opt: Option<i64> = if let Some(stripped) = scrobble.imdb_id.strip_prefix("mal-") {
            stripped.parse::<i64>().ok()
        } else if let Some(stripped) = scrobble.imdb_id.strip_prefix("mal:") {
            stripped.parse::<i64>().ok()
        } else {
            None
        };

        let media_id = if let Some(mal_id) = mal_id_opt {
            let query = "query ($idMal: Int) { Media (idMal: $idMal, type: ANIME) { id } }";
            let data = self
                .execute_graphql(Some(&token), query, json!({ "idMal": mal_id }))
                .await?;
            data.get("Media")
                .and_then(|m| m.get("id"))
                .and_then(|i| i.as_i64())
                .ok_or_else(|| "media not found on anilist".to_owned())?
        } else {
            return Ok(()); // non-anime or unmapped title
        };

        let mutation = r#"
            mutation ($mediaId: Int, $progress: Int, $status: MediaListStatus) {
                SaveMediaListEntry (mediaId: $mediaId, progress: $progress, status: $status) {
                    id
                    status
                    progress
                }
            }
        "#;

        self.execute_graphql(
            Some(&token),
            mutation,
            json!({
                "mediaId": media_id,
                "progress": episode,
                "status": status,
            }),
        )
        .await?;

        Ok(())
    }

    async fn watchlist(&self, db: &Database, limit: usize) -> Result<Vec<Value>, String> {
        let token = access_token(db, self.id())
            .await
            .ok_or_else(|| "anilist not connected".to_owned())?;

        let query = r#"
            query {
                Viewer {
                    id
                    mediaListOptions { scoreFormat }
                }
            }
        "#;
        let viewer_data = self.execute_graphql(Some(&token), query, json!({})).await?;
        let user_id = viewer_data
            .get("Viewer")
            .and_then(|v| v.get("id"))
            .and_then(|i| i.as_i64())
            .ok_or_else(|| "viewer id not found".to_owned())?;

        let list_query = r#"
            query ($userId: Int) {
                MediaListCollection (userId: $userId, type: ANIME, status: PLANNING) {
                    lists {
                        entries {
                            id
                            media {
                                id
                                idMal
                                title { english romaji }
                                coverImage { large }
                            }
                        }
                    }
                }
            }
        "#;

        let list_data = self
            .execute_graphql(Some(&token), list_query, json!({ "userId": user_id }))
            .await?;

        let mut out = Vec::new();
        if let Some(lists) = list_data
            .get("MediaListCollection")
            .and_then(|c| c.get("lists"))
            .and_then(|l| l.as_array())
        {
            for l in lists {
                if let Some(entries) = l.get("entries").and_then(|e| e.as_array()) {
                    for entry in entries {
                        if out.len() >= limit {
                            break;
                        }
                        if let Some(media) = entry.get("media") {
                            let title = media
                                .get("title")
                                .and_then(|t| t.get("english").or_else(|| t.get("romaji")))
                                .and_then(|s| s.as_str())
                                .unwrap_or("Anime");
                            let poster = media
                                .get("coverImage")
                                .and_then(|c| c.get("large"))
                                .and_then(|s| s.as_str());
                            let id_mal = media.get("idMal").and_then(|i| i.as_i64());
                            let imdb_id = id_mal
                                .map(|m| format!("mal-{m}"))
                                .unwrap_or_else(|| format!("al-{}", media["id"]));

                            out.push(json!({
                                "imdb_id": imdb_id,
                                "media_type": "series",
                                "name": title,
                                "poster_url": poster,
                            }));
                        }
                    }
                }
            }
        }

        Ok(out)
    }

    async fn add_to_watchlist(&self, db: &Database, item: &WatchItem) -> Result<(), String> {
        let token = access_token(db, self.id())
            .await
            .ok_or_else(|| "anilist not connected".to_owned())?;

        let mal_id_opt = item
            .imdb_id
            .strip_prefix("mal-")
            .or_else(|| item.imdb_id.strip_prefix("mal:"))
            .and_then(|s| s.parse::<i64>().ok());

        let Some(mal_id) = mal_id_opt else {
            return Ok(());
        };

        let media_query = "query ($idMal: Int) { Media (idMal: $idMal, type: ANIME) { id } }";
        let media_res = self
            .execute_graphql(Some(&token), media_query, json!({ "idMal": mal_id }))
            .await?;
        let media_id = media_res
            .get("Media")
            .and_then(|m| m.get("id"))
            .and_then(|i| i.as_i64())
            .ok_or_else(|| "media not found".to_owned())?;

        let mutation = "mutation ($mediaId: Int) { SaveMediaListEntry (mediaId: $mediaId, status: PLANNING) { id } }";
        self.execute_graphql(Some(&token), mutation, json!({ "mediaId": media_id }))
            .await?;

        Ok(())
    }

    async fn remove_from_watchlist(&self, db: &Database, item: &WatchItem) -> Result<(), String> {
        let token = access_token(db, self.id())
            .await
            .ok_or_else(|| "anilist not connected".to_owned())?;

        let mal_id_opt = item
            .imdb_id
            .strip_prefix("mal-")
            .or_else(|| item.imdb_id.strip_prefix("mal:"))
            .and_then(|s| s.parse::<i64>().ok());

        let Some(mal_id) = mal_id_opt else {
            return Ok(());
        };

        let entry_query = r#"
            query ($idMal: Int) {
                Media (idMal: $idMal, type: ANIME) {
                    mediaListEntry { id }
                }
            }
        "#;
        let entry_res = self
            .execute_graphql(Some(&token), entry_query, json!({ "idMal": mal_id }))
            .await?;
        let entry_id = entry_res
            .get("Media")
            .and_then(|m| m.get("mediaListEntry"))
            .and_then(|e| e.get("id"))
            .and_then(|i| i.as_i64());

        if let Some(id) = entry_id {
            let delete_mutation = "mutation ($id: Int) { DeleteMediaListEntry (id: $id) { deleted } }";
            self.execute_graphql(Some(&token), delete_mutation, json!({ "id": id }))
                .await?;
        }

        Ok(())
    }

    async fn mark_watched(&self, db: &Database, item: &WatchItem, watched: bool) -> Result<(), String> {
        let token = access_token(db, self.id())
            .await
            .ok_or_else(|| "anilist not connected".to_owned())?;

        let mal_id_opt = item
            .imdb_id
            .strip_prefix("mal-")
            .or_else(|| item.imdb_id.strip_prefix("mal:"))
            .and_then(|s| s.parse::<i64>().ok());

        let Some(mal_id) = mal_id_opt else {
            return Ok(());
        };

        let media_query = "query ($idMal: Int) { Media (idMal: $idMal, type: ANIME) { id episodes } }";
        let media_res = self
            .execute_graphql(Some(&token), media_query, json!({ "idMal": mal_id }))
            .await?;
        let media = media_res.get("Media").ok_or_else(|| "media not found".to_owned())?;
        let media_id = media.get("id").and_then(|i| i.as_i64()).unwrap_or(0);
        let episodes = media.get("episodes").and_then(|e| e.as_i64()).unwrap_or(1);

        let status = if watched { "COMPLETED" } else { "CURRENT" };
        let progress = if watched { episodes } else { 0 };

        let mutation = r#"
            mutation ($mediaId: Int, $status: MediaListStatus, $progress: Int) {
                SaveMediaListEntry (mediaId: $mediaId, status: $status, progress: $progress) { id }
            }
        "#;
        self.execute_graphql(
            Some(&token),
            mutation,
            json!({
                "mediaId": media_id,
                "status": status,
                "progress": progress,
            }),
        )
        .await?;

        Ok(())
    }
}
