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
  :root { color-scheme: dark; --bg:#0b0d12; --surface:#151922; --raised:#1f2430; --ink:#f2f4f8; --muted:#98a0b3; --accent:#d3a064; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin:0; background:var(--bg); color:var(--ink); font-family: system-ui, -apple-system, "Segoe UI", sans-serif; min-height:100vh; }
  .wrap { max-width: 460px; margin: 0 auto; padding: 16px 16px 40px; display:flex; flex-direction:column; gap:16px; }
  header { display:flex; align-items:baseline; justify-content:space-between; }
  h1 { font-size: 20px; margin: 0; letter-spacing:-0.01em; }
  .status { font-size: 13px; color: var(--muted); }
  .status.ok { color: #7ee0a6; }
  .status.err { color: #ff8f8f; }
  .card { background: var(--surface); border:1px solid rgba(255,255,255,0.08); border-radius:14px; padding:16px; }
  .join { display:flex; flex-direction:column; gap:10px; }
  .join input { font-size:22px; letter-spacing:0.28em; text-align:center; text-transform:uppercase; padding:14px; border-radius:10px; border:1px solid rgba(255,255,255,0.15); background:var(--raised); color:var(--ink); }
  .now { display:flex; flex-direction:column; gap:6px; }
  .now .title { font-size:17px; font-weight:600; }
  .now .time { font-size:13px; color:var(--muted); font-variant-numeric: tabular-nums; }
  .bar { height:6px; border-radius:999px; background: var(--raised); overflow:hidden; }
  .bar > i { display:block; height:100%; width:0%; background: var(--accent); transition: width 250ms linear; }
  .pad { display:grid; grid-template-columns: repeat(3, 1fr); gap:10px; }
  button { font: inherit; color: var(--ink); background: var(--raised); border:1px solid rgba(255,255,255,0.08); border-radius:12px; padding:16px 10px; font-weight:600; cursor:pointer; }
  button:active { background: color-mix(in srgb, var(--accent) 30%, var(--raised)); }
  button.wide { grid-column: span 3; }
  button.ghost { background: transparent; }
  .transport { display:grid; grid-template-columns: repeat(3, 1fr); gap:10px; }
  .empty { color: var(--muted); font-size:14px; }
  .hidden { display:none; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>SwormHarbor Remote</h1>
    <span id="status" class="status">idle</span>
  </header>

  <section class="card join" id="joinCard">
    <label for="code">Enter the code shown on your TV</label>
    <input id="code" inputmode="text" autocomplete="off" autocapitalize="characters" maxlength="6" placeholder="ABC123" />
    <button id="connect">Connect</button>
  </section>

  <section class="card now hidden" id="nowCard">
    <div class="title" id="title">Nothing playing</div>
    <div class="time" id="time">0:00 / 0:00</div>
    <div class="bar"><i id="bar"></i></div>
  </section>

  <section class="card hidden" id="controlCard" style="display:flex;flex-direction:column;gap:14px;">
    <div class="transport">
      <button data-seek="-10">−10s</button>
      <button id="toggle">Play/Pause</button>
      <button data-seek="10">+10s</button>
    </div>
    <div class="pad">
      <button class="ghost"></button>
      <button data-nav="up">▲</button>
      <button class="ghost"></button>
      <button data-nav="left">◀</button>
      <button data-nav="select">OK</button>
      <button data-nav="right">▶</button>
      <button class="ghost"></button>
      <button data-nav="down">▼</button>
      <button class="ghost"></button>
      <button class="wide" data-nav="back">Back</button>
    </div>
  </section>
</div>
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
    if (code.length < 4) { setStatus("enter the code", "err"); return; }
    try { localStorage.setItem("swormharbor.remoteCode", code); } catch (e) {}
    var proto = location.protocol === "https:" ? "wss:" : "ws:";
    var url = proto + "//" + location.host + "/api/remote?role=client&code=" + encodeURIComponent(code);
    setStatus("connecting…");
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
    socket.onerror = function () { setStatus("connection error", "err"); };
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

  var preset = params.get("code") || (function () { try { return localStorage.getItem("swormharbor.remoteCode"); } catch (e) { return null; } })();
  if (preset) { codeInput.value = preset.toUpperCase(); connect(preset); }

  setInterval(function () { send({ action: "ping" }); }, 20000);
})();
</script>
</body>
</html>"##;
