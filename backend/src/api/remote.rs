//! Companion-remote HTTP + WebSocket surface.
//!
//! * `POST /api/v1/remote/room` — the TV opens a pairing room, returns its code.
//! * `GET  /api/remote` — WS upgrade (`?role=host|client&code=…`).
//! * `GET  /remote` — a self-contained phone remote page.

use axum::extract::ws::{Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::{Html, Response};
use axum::Json;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::AppState;

const MAX_CODE_LEN: usize = 12;

#[derive(Deserialize)]
pub struct RemoteQuery {
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub code: String,
}

/// `POST /api/v1/remote/room` — create a room and return its pairing code.
pub async fn create_room(State(state): State<AppState>) -> Json<Value> {
    let code = state.remote.create_room().await;
    Json(json!({ "code": code }))
}

/// `GET /remote` — the phone remote UI.
pub async fn page() -> Html<&'static str> {
    Html(PAGE)
}

/// `GET /api/remote` — WebSocket upgrade for the host (TV) or a client (phone).
pub async fn ws(
    ws: WebSocketUpgrade,
    Query(query): Query<RemoteQuery>,
    State(state): State<AppState>,
) -> Response {
    ws.on_upgrade(move |socket| handle(socket, state, query))
}

async fn handle(socket: WebSocket, state: AppState, query: RemoteQuery) {
    let code = query.code.trim().to_uppercase();
    if code.is_empty() || code.len() > MAX_CODE_LEN {
        return;
    }
    let is_host = query.role == "host";

    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();

    let client_id = if is_host {
        state.remote.register_host(&code, tx).await;
        None
    } else {
        Some(state.remote.register_client(&code, tx).await)
    };

    let role = if is_host { "host" } else { "client" };
    let hello = json!({ "t": "hello", "proto": 1, "server": "swormharbor-remote", "role": role })
        .to_string();
    let _ = sink.send(Message::Text(Utf8Bytes::from(hello))).await;

    let writer = tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            if sink.send(Message::Text(Utf8Bytes::from(text))).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(message)) = stream.next().await {
        match message {
            Message::Text(text) => state.remote.route(&code, is_host, text.as_str()).await,
            Message::Close(_) => break,
            _ => {}
        }
    }

    match client_id {
        Some(id) => state.remote.unregister_client(&code, id).await,
        None => state.remote.unregister_host(&code).await,
    }
    writer.abort();
}

const PAGE: &str = r##"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<meta name="theme-color" content="#0b0d12" />
<title>SwormHarbor Remote</title>
<style>
  :root { color-scheme: dark; --bg:#0b0d12; --surface:#151922; --raised:#1f2430; --ink:#f2f4f8; --muted:#98a0b3; --accent:#d3a064; --accent-dim:rgba(211,160,100,0.18); }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin:0; background:var(--bg); color:var(--ink); font-family: system-ui, -apple-system, "Segoe UI", sans-serif; min-height:100vh; padding-bottom:70px; }
  .wrap { max-width: 460px; margin: 0 auto; padding: 14px 14px 20px; display:flex; flex-direction:column; gap:14px; }
  header { display:flex; align-items:baseline; justify-content:space-between; }
  h1 { font-size: 19px; margin: 0; letter-spacing:-0.01em; font-weight:700; }
  .status { font-size: 13px; color: var(--muted); }
  .status.ok { color: #7ee0a6; }
  .status.err { color: #ff8f8f; }
  .card { background: var(--surface); border:1px solid rgba(255,255,255,0.08); border-radius:14px; padding:14px; }
  .join { display:flex; flex-direction:column; gap:10px; }
  .join input { font-size:22px; letter-spacing:0.28em; text-align:center; text-transform:uppercase; padding:12px; border-radius:10px; border:1px solid rgba(255,255,255,0.15); background:var(--raised); color:var(--ink); }
  .now { display:flex; flex-direction:column; gap:6px; }
  .now .title { font-size:16px; font-weight:600; }
  .now .time { font-size:13px; color:var(--muted); font-variant-numeric: tabular-nums; }
  .bar { height:6px; border-radius:999px; background: var(--raised); overflow:hidden; }
  .bar > i { display:block; height:100%; width:0%; background: var(--accent); transition: width 250ms linear; }
  .pad { display:grid; grid-template-columns: repeat(3, 1fr); gap:10px; }
  button { font: inherit; color: var(--ink); background: var(--raised); border:1px solid rgba(255,255,255,0.08); border-radius:12px; padding:14px 10px; font-weight:600; cursor:pointer; }
  button:active { background: color-mix(in srgb, var(--accent) 30%, var(--raised)); }
  button.wide { grid-column: span 3; }
  button.ghost { background: transparent; border-color: transparent; }
  button.primary { background: var(--accent); color: #0b0b0b; border-color: transparent; }
  button.small { padding: 8px 12px; font-size: 13px; border-radius: 8px; }
  .transport { display:grid; grid-template-columns: repeat(3, 1fr); gap:10px; }
  .quicknav { display:grid; grid-template-columns: repeat(3, 1fr); gap:8px; margin-top:8px; }
  .quicknav button { padding:10px 6px; font-size:13px; }
  .tabs { position:fixed; bottom:0; left:0; right:0; height:60px; background:var(--surface); border-top:1px solid rgba(255,255,255,0.1); display:flex; z-index:100; }
  .tab-btn { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:3px; font-size:11px; font-weight:600; color:var(--muted); background:transparent; border:none; border-radius:0; padding:0; }
  .tab-btn.active { color:var(--accent); }
  .tab-pane { display:none; flex-direction:column; gap:14px; }
  .tab-pane.active { display:flex; }
  .search-box { display:flex; gap:8px; }
  .search-box input { flex:1; font-size:16px; padding:12px 14px; border-radius:10px; border:1px solid rgba(255,255,255,0.15); background:var(--raised); color:var(--ink); }
  .item-list { display:flex; flex-direction:column; gap:10px; }
  .item-card { display:flex; gap:12px; background:var(--raised); border-radius:10px; padding:10px; align-items:center; }
  .item-card img { width:48px; height:72px; object-fit:cover; border-radius:6px; background:#2a303c; flex-shrink:0; }
  .item-info { flex:1; min-width:0; }
  .item-title { font-weight:600; font-size:15px; margin:0 0 4px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .item-sub { font-size:12px; color:var(--muted); margin:0; }
  .theme-grid { display:grid; grid-template-columns: repeat(2, 1fr); gap:8px; }
  .theme-btn { text-align:left; padding:12px; font-size:13px; border-radius:8px; }
  .theme-btn.active { border-color:var(--accent); background:var(--accent-dim); }
  .hidden { display:none !important; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>SwormHarbor</h1>
    <span id="status" class="status">idle</span>
  </header>

  <div id="tab-remote" class="tab-pane active">
    <section class="card join" id="joinCard">
      <label for="code">Enter code shown on TV</label>
      <input id="code" inputmode="text" autocomplete="off" autocapitalize="characters" maxlength="6" placeholder="ABC123" />
      <button class="primary" id="connect">Connect</button>
    </section>

    <section class="card now hidden" id="nowCard">
      <div class="title" id="title">Nothing playing</div>
      <div class="time" id="time">0:00 / 0:00</div>
      <div class="bar"><i id="bar"></i></div>
    </section>

    <section class="card hidden" id="controlCard" style="display:flex;flex-direction:column;gap:14px;">
      <div class="transport">
        <button data-seek="-10">−10s</button>
        <button id="toggle" class="primary">Play / Pause</button>
        <button data-seek="10">+10s</button>
      </div>
      <div class="pad">
        <button class="ghost"></button>
        <button data-nav="up">▲</button>
        <button class="ghost"></button>
        <button data-nav="left">◀</button>
        <button data-nav="select" style="background:var(--accent);color:#000;">OK</button>
        <button data-nav="right">▶</button>
        <button class="ghost"></button>
        <button data-nav="down">▼</button>
        <button class="ghost"></button>
        <button class="wide" data-nav="back">Back</button>
      </div>
      <div class="quicknav">
        <button id="btnNavSearch">Search</button>
        <button id="btnNavLibrary">Library</button>
        <button id="btnNavSettings">Settings</button>
      </div>
    </section>
  </div>

  <div id="tab-search" class="tab-pane">
    <div class="search-box">
      <input id="searchInput" placeholder="Search movies, series, anime…" />
      <button class="primary" id="searchBtn">Find</button>
    </div>
    <div id="searchResults" class="item-list"></div>
  </div>

  <div id="tab-library" class="tab-pane">
    <div style="display:flex;gap:8px;margin-bottom:6px;">
      <button class="small primary" id="btnLibWatchlist">Watchlist</button>
      <button class="small" id="btnLibContinue">Continue</button>
    </div>
    <div id="libraryResults" class="item-list"></div>
  </div>

  <div id="tab-settings" class="tab-pane">
    <div class="card">
      <h3 style="margin:0 0 10px;font-size:15px;">TV Theme</h3>
      <div class="theme-grid" id="themeGrid"></div>
    </div>
    <div class="card">
      <h3 style="margin:0 0 10px;font-size:15px;">Harbor Backup (.harbx)</h3>
      <p style="font-size:12px;color:var(--muted);margin:0 0 10px;">Restore settings, addons, favorites, and resume from a Harbor backup file.</p>
      <input type="file" id="backupFileInput" accept=".harbx,.json" style="margin-bottom:8px;font-size:13px;" />
      <div id="backupMsg" style="font-size:13px;color:var(--accent);"></div>
    </div>
  </div>
</div>

<nav class="tabs">
  <button class="tab-btn active" data-tab="remote"><span>🎮</span>Remote</button>
  <button class="tab-btn" data-tab="search"><span>🔍</span>Search</button>
  <button class="tab-btn" data-tab="library"><span>📚</span>Library</button>
  <button class="tab-btn" data-tab="settings"><span>⚙️</span>Settings</button>
</nav>

<script>
(function () {
  var params = new URLSearchParams(location.search);
  var el = function (id) { return document.getElementById(id); };
  var codeInput = el("code");
  var statusEl = el("status");
  var snapshot = null;
  var socket = null;

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = "status" + (cls ? " " + cls : "");
  }

  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  function send(command) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ t: "cmd", command: command }));
  }

  function render() {
    if (!snapshot) return;
    el("nowCard").classList.remove("hidden");
    el("controlCard").classList.remove("hidden");
    el("joinCard").classList.add("hidden");
    el("title").textContent = snapshot.idle ? "Nothing playing" : (snapshot.mediaTitle || "Playing");
    el("time").textContent = fmt(snapshot.positionSec) + " / " + fmt(snapshot.durationSec);
    var pct = snapshot.durationSec > 0 ? Math.min(100, (snapshot.positionSec / snapshot.durationSec) * 100) : 0;
    el("bar").style.width = pct + "%";
  }

  function connect(code) {
    code = (code || "").trim().toUpperCase();
    if (code.length < 4) { setStatus("enter code", "err"); return; }
    try { localStorage.setItem("swormharbor.remoteCode", code); } catch (e) {}
    var proto = location.protocol === "https:" ? "wss:" : "ws:";
    var url = proto + "//" + location.host + "/api/remote?role=client&code=" + encodeURIComponent(code);
    setStatus("connecting…");
    if (socket) { try { socket.close(); } catch(e){} }
    socket = new WebSocket(url);
    socket.onopen = function () {
      setStatus("connected", "ok");
      socket.send(JSON.stringify({ t: "hello", client: "swormharbor-remote", proto: 1 }));
    };
    socket.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (msg.t === "snapshot") { snapshot = msg.snapshot; render(); }
    };
    socket.onclose = function () { setStatus("disconnected", "err"); };
    socket.onerror = function () { setStatus("error", "err"); };
  }

  el("connect").addEventListener("click", function () { connect(codeInput.value); });
  codeInput.addEventListener("keydown", function (e) { if (e.key === "Enter") connect(codeInput.value); });
  el("toggle").addEventListener("click", function () { send({ action: "toggle" }); });

  Array.prototype.forEach.call(document.querySelectorAll("[data-seek]"), function (b) {
    b.addEventListener("click", function () {
      var delta = Number(b.getAttribute("data-seek"));
      var pos = (snapshot ? snapshot.positionSec : 0) + delta;
      send({ action: "seek", positionSec: Math.max(0, pos) });
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll("[data-nav]"), function (b) {
    b.addEventListener("click", function () { send({ action: "nav", key: b.getAttribute("data-nav") }); });
  });

  el("btnNavSearch").addEventListener("click", function () { send({ action: "openSearch" }); });
  el("btnNavLibrary").addEventListener("click", function () { send({ action: "openLibrary" }); });
  el("btnNavSettings").addEventListener("click", function () { send({ action: "openSettings" }); });

  // Tab switching
  Array.prototype.forEach.call(document.querySelectorAll(".tab-btn"), function (btn) {
    btn.addEventListener("click", function () {
      var tab = btn.getAttribute("data-tab");
      Array.prototype.forEach.call(document.querySelectorAll(".tab-btn"), function (b) { b.classList.remove("active"); });
      Array.prototype.forEach.call(document.querySelectorAll(".tab-pane"), function (p) { p.classList.remove("active"); });
      btn.classList.add("active");
      var targetPane = el("tab-" + tab);
      if (targetPane) targetPane.classList.add("active");
      if (tab === "library") loadLibraryWatchlist();
      if (tab === "settings") loadSettingsThemes();
    });
  });

  // Search feature -> Play on TV
  function doSearch() {
    var q = el("searchInput").value.trim();
    if (!q) return;
    el("searchResults").innerHTML = "<p style='color:var(--muted);'>Searching…</p>";
    fetch("/api/v1/catalog/search?q=" + encodeURIComponent(q))
      .then(function(r) { return r.json(); })
      .then(function(data) {
        var items = data.items || [];
        if (!items.length) { el("searchResults").innerHTML = "<p style='color:var(--muted);'>No results found.</p>"; return; }
        var html = "";
        items.forEach(function(item) {
          var poster = item.poster_url || "";
          html += '<div class="item-card">' +
            (poster ? '<img src="' + poster + '" />' : '<div style="width:48px;height:72px;background:#2a303c;border-radius:6px;flex-shrink:0;"></div>') +
            '<div class="item-info">' +
            '<h4 class="item-title">' + (item.title || item.name || "") + '</h4>' +
            '<p class="item-sub">' + (item.year || "") + ' · ' + (item.media_type || "") + '</p>' +
            '</div>' +
            '<button class="small primary" onclick="window.playOnTv(\'' + item.imdb_id + '\', \'' + item.media_type + '\', \'' + (item.title || item.name || "").replace(/'/g, "\\'") + '\')">Play on TV</button>' +
            '</div>';
        });
        el("searchResults").innerHTML = html;
      })
      .catch(function() { el("searchResults").innerHTML = "<p style='color:#ff8f8f;'>Search error</p>"; });
  }

  el("searchBtn").addEventListener("click", doSearch);
  el("searchInput").addEventListener("keydown", function(e) { if (e.key === "Enter") doSearch(); });

  window.playOnTv = function(imdbId, mediaType, title) {
    send({ action: "playTitle", imdbId: imdbId, mediaType: mediaType, title: title });
    setStatus("Playing on TV…", "ok");
  };

  // Library tab
  function loadLibraryWatchlist() {
    el("libraryResults").innerHTML = "<p style='color:var(--muted);'>Loading watchlist…</p>";
    fetch("/api/v1/tracking/watchlist")
      .then(function(r) { return r.json(); })
      .then(function(data) {
        var items = data.items || [];
        if (!items.length) { el("libraryResults").innerHTML = "<p style='color:var(--muted);'>Watchlist is empty.</p>"; return; }
        renderLibraryItems(items);
      })
      .catch(function() { el("libraryResults").innerHTML = "<p style='color:#ff8f8f;'>Error loading watchlist</p>"; });
  }

  function loadLibraryContinue() {
    el("libraryResults").innerHTML = "<p style='color:var(--muted);'>Loading continue watching…</p>";
    fetch("/api/v1/catalog/continue")
      .then(function(r) { return r.json(); })
      .then(function(data) {
        var items = data.items || [];
        if (!items.length) { el("libraryResults").innerHTML = "<p style='color:var(--muted);'>No continue watching items.</p>"; return; }
        renderLibraryItems(items);
      })
      .catch(function() { el("libraryResults").innerHTML = "<p style='color:#ff8f8f;'>Error loading items</p>"; });
  }

  function renderLibraryItems(items) {
    var html = "";
    items.forEach(function(item) {
      var poster = item.poster_url || "";
      var id = item.imdb_id || item.key;
      html += '<div class="item-card">' +
        (poster ? '<img src="' + poster + '" />' : '<div style="width:48px;height:72px;background:#2a303c;border-radius:6px;flex-shrink:0;"></div>') +
        '<div class="item-info">' +
        '<h4 class="item-title">' + (item.title || item.name || "") + '</h4>' +
        '<p class="item-sub">' + (item.media_type || "") + '</p>' +
        '</div>' +
        '<button class="small primary" onclick="window.playOnTv(\'' + id + '\', \'' + (item.media_type || "movie") + '\', \'' + (item.title || item.name || "").replace(/'/g, "\\'") + '\')">Play</button>' +
        '</div>';
    });
    el("libraryResults").innerHTML = html;
  }

  el("btnLibWatchlist").addEventListener("click", function() {
    el("btnLibWatchlist").className = "small primary";
    el("btnLibContinue").className = "small";
    loadLibraryWatchlist();
  });
  el("btnLibContinue").addEventListener("click", function() {
    el("btnLibContinue").className = "small primary";
    el("btnLibWatchlist").className = "small";
    loadLibraryContinue();
  });

  // Settings & Harbor backup import
  var THEMES = [
    { id: "cool-grey", name: "Cool Grey" },
    { id: "deep-space", name: "Deep Space" },
    { id: "nord", name: "Nord" },
    { id: "midnight", name: "Midnight" },
    { id: "ember", name: "Ember" },
    { id: "forest", name: "Forest" },
    { id: "crimson", name: "Crimson" },
    { id: "dracula", name: "Dracula" },
    { id: "solarized-dark", name: "Solarized Dark" },
    { id: "gruvbox", name: "Gruvbox" },
    { id: "synthwave", name: "Synthwave" }
  ];

  function loadSettingsThemes() {
    fetch("/api/v1/settings")
      .then(function(r) { return r.json(); })
      .then(function(data) {
        var current = (data.settings && data.settings.theme) || "cool-grey";
        var html = "";
        THEMES.forEach(function(t) {
          var active = t.id === current ? " active" : "";
          html += '<button class="theme-btn' + active + '" onclick="window.setTheme(\'' + t.id + '\')">' + t.name + '</button>';
        });
        el("themeGrid").innerHTML = html;
      });
  }

  window.setTheme = function(themeId) {
    fetch("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: themeId })
    }).then(function() { loadSettingsThemes(); });
  };

  el("backupFileInput").addEventListener("change", function(e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    var sizeLabel = file.size ? " (" + Math.round(file.size / 1024) + " KB)" : "";
    el("backupMsg").textContent = "Uploading and restoring backup" + sizeLabel + "…";
    var reader = new FileReader();
    reader.onload = function(evt) {
      fetch("/api/v1/harbor/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: evt.target.result
      })
      .then(function(r) {
        if (!r.ok) {
          return r.text().then(function(t) { throw new Error("HTTP " + r.status + ": " + t); });
        }
        return r.json();
      })
      .then(function(res) {
        if (res.success) {
          el("backupMsg").textContent = "Success! Restored " + res.imported.settings + " settings, " + res.imported.addons + " addons, " + res.imported.favorites + " favorites, " + res.imported.resume + " resume.";
        } else {
          el("backupMsg").textContent = "Import failed: " + (res.error || "unknown");
        }
      })
      .catch(function(err) { el("backupMsg").textContent = "Import error: " + err.message; });
    };
    reader.readAsText(file);
  });

  var preset = params.get("code") || (function () { try { return localStorage.getItem("swormharbor.remoteCode"); } catch (e) { return null; } })();
  if (preset) { codeInput.value = preset.toUpperCase(); connect(preset); }

  setInterval(function () { send({ action: "ping" }); }, 20000);
})();
</script>
</body>
</html>"##;
