// Booth app: two PCs (booth A / booth B) connected P2P with PeerJS.
// Each person answers questions about the other; booth A prints one shared receipt.
import { QUESTIONS, buildReceipt } from "./receipt.js";

const $ = s => document.querySelector(s);
const ID_PREFIX = "sinkingnight-v1-";
const PRINT_DELAY_MS = 3500;
// STUN only: PeerJS's bundled free relay (TURN) hosts no longer exist, so there is no relay fallback.
const ICE_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];

// ---------- config (localStorage, overridable by URL params) ----------
const params = new URLSearchParams(location.search);
const DEFAULTS = { booth: "", room: "", expiry: "", paper: "58", store: "ふたりの日々 商店" };
function loadConfig() {
  let c = { ...DEFAULTS };
  try { Object.assign(c, JSON.parse(localStorage.getItem("sn-config") || "{}")); } catch {}
  for (const k of ["booth", "room", "expiry", "paper", "store"]) if (params.has(k)) c[k] = params.get(k);
  c.booth = (c.booth || "").toUpperCase();
  return c;
}
function saveConfig(c) { try { localStorage.setItem("sn-config", JSON.stringify(c)); } catch {} }
let config = loadConfig();

// ---------- state ----------
let phase = "setup";        // setup | welcome | q | wait | making | done
let qIndex = 0;
let answers = {};
let mine = null;            // my final answers (object) once submitted
let theirs = null;          // partner's final answers
let partnerProgress = 0;
let printed = false;

// ---------- screens ----------
function show(tplId) {
  const node = $(tplId).content.cloneNode(true);
  const main = $("#screen");
  main.replaceChildren(node);
  return main;
}

function renderSetup() {
  phase = "setup";
  stopPeer();   // release our ID while the settings screen is open
  $("#bar").hidden = true;
  show("#tpl-setup");
  $("#f-booth").value = config.booth || "A";
  $("#f-room").value = config.room || String(Math.floor(1000 + Math.random() * 9000));
  $("#f-expiry").value = config.expiry || "";
  $("#f-paper").value = config.paper || "58";
  $("#f-store").value = config.store || DEFAULTS.store;
  $("#f-save").onclick = () => {
    const room = $("#f-room").value.replace(/[^0-9A-Za-z]/g, "");
    if (!room) { $("#f-room").focus(); return; }
    config = {
      booth: $("#f-booth").value, room,
      expiry: $("#f-expiry").value, paper: $("#f-paper").value,
      store: $("#f-store").value.trim() || DEFAULTS.store,
    };
    saveConfig(config);
    failures = 0;
    startPeer();
    renderWelcome();
  };
}

function renderWelcome() {
  phase = "welcome";
  $("#bar").hidden = false;
  show("#tpl-welcome");
  $("#start").onclick = () => { qIndex = 0; renderQuestion(); };
  $("#start").focus();
}

function renderQuestion() {
  phase = "q";
  const q = QUESTIONS[qIndex];
  show("#tpl-question");
  $("#q-count").textContent = `質問 ${qIndex + 1} / ${QUESTIONS.length}`;
  $("#q-label").textContent = q.label;
  $("#q-hint").textContent = q.hint;

  const field = $("#q-field");
  let input;
  if (q.type === "area") {
    input = document.createElement("textarea");
  } else if (q.type === "number") {
    const wrap = document.createElement("div");
    wrap.className = "years";
    input = document.createElement("input");
    input.inputMode = "numeric";
    const unit = document.createElement("span");
    unit.textContent = "年前";
    wrap.append(input, unit);
    field.append(wrap);
  } else {
    input = document.createElement("input");
  }
  input.id = `a-${q.key}`;
  input.maxLength = q.max;
  input.autocomplete = "off";
  input.value = answers[q.key] ?? "";
  if (!input.parentNode) field.append(input);

  const next = $("#q-next");
  const back = $("#q-back");
  next.textContent = qIndex === QUESTIONS.length - 1 ? "送る" : "つぎへ";
  back.disabled = qIndex === 0;

  const clean = () => {
    let v = input.value.replace(/[\r\n]+/g, " ");
    if (q.type === "number") v = v.replace(/[０-９]/g, d => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/\D/g, "");
    return v.slice(0, q.max);
  };
  const update = () => {
    const v = clean();
    $("#q-counter").textContent = q.type === "number" ? "" : `${v.length} / ${q.max}`;
    next.disabled = v.trim() === "";
  };
  input.addEventListener("input", update);
  input.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.isComposing && !e.shiftKey) { e.preventDefault(); if (!next.disabled) next.click(); }
  });
  update();
  input.focus();

  back.onclick = () => { answers[q.key] = clean(); qIndex--; renderQuestion(); };
  next.onclick = () => {
    answers[q.key] = clean().trim();
    if (qIndex < QUESTIONS.length - 1) {
      qIndex++;
      sendState();
      renderQuestion();
    } else {
      mine = { ...answers };
      sendState();
      afterSubmit();
    }
  };
}

function afterSubmit() {
  if (theirs) renderMaking(); else { phase = "wait"; show("#tpl-wait"); }
}

function renderMaking() {
  if (phase === "making" || phase === "done") return;
  phase = "making";
  show("#tpl-making");
  setTimeout(async () => {
    if (config.booth === "A" && !printed) { printed = true; await printReceipt(); }
    renderDone();
  }, PRINT_DELAY_MS);
}

function renderDone() {
  phase = "done";
  show("#tpl-done");
  $("#finish").onclick = () => { send({ t: "reset" }); resetSession(); };
}

function resetSession() {
  qIndex = 0; answers = {}; mine = null; theirs = null; partnerProgress = 0; printed = false;
  $("#print-root").replaceChildren();
  renderPips();
  renderWelcome();
}

// ---------- printing ----------
function nextReceiptNo() {
  let n = 1;
  try { n = (parseInt(localStorage.getItem("sn-no") || "0", 10) || 0) + 1; localStorage.setItem("sn-no", String(n)); } catch {}
  return n;
}

async function renderReceipt(a, b, no) {
  const root = $("#print-root");
  root.innerHTML = buildReceipt({ a, b, config, now: new Date(), no });
  try { await document.fonts.ready; } catch {}
  const px = root.firstElementChild.getBoundingClientRect().height;
  const mm = Math.ceil(px * 25.4 / 96) + 6;
  $("#page-size").textContent = `@page { size: ${config.paper}mm ${mm}mm; margin: 0; }`;
}

async function printReceipt() {
  // a = answers written at booth A, b = at booth B. This runs on booth A.
  await renderReceipt(mine, theirs, nextReceiptNo());
  window.print();
}

// ---------- P2P (PeerJS) ----------
let peer = null, conn = null, pending = null, dialTimer = null, restartTimer = null, failures = 0;
const myId = () => ID_PREFIX + config.room + "-" + config.booth.toLowerCase();
const otherId = () => ID_PREFIX + config.room + "-" + (config.booth === "A" ? "b" : "a");

function setStatus(text, state) {
  $("#status").textContent = text;
  $("#dot").className = "dot " + (state || "");
}

function stopPeer() {
  clearTimeout(dialTimer);
  clearTimeout(restartTimer);
  restartTimer = null;
  const old = peer;
  peer = null; conn = null; pending = null;   // cleared first so the old peer's late events are ignored
  if (old) { try { old.destroy(); } catch {} }
}
// Reconnect to the signalling server, waiting longer each time (3, 6, 12, 24, 30s).
// Retrying without a pause gets us rate-limited (HTTP 429) by the public server.
function restartLater() {
  if (restartTimer) return;
  const wait = Math.min(30, 3 * 2 ** failures++);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    // Keep a live partner connection: it works without the signalling server.
    if (conn && conn.open && peer && !peer.destroyed) { if (peer.disconnected) peer.reconnect(); }
    else startPeer();
  }, wait * 1000);
}

function startPeer() {
  stopPeer();
  if (typeof Peer === "undefined") { setStatus("PeerJSを読み込めませんでした（ネット接続を確認）", "off"); return; }
  setStatus(`ブース${config.booth}・部屋${config.room}：相手を待っています…`);
  const p = peer = new Peer(myId(), { debug: 1, config: { iceServers: ICE_SERVERS } });
  p.on("open", () => {
    if (peer !== p) return;
    failures = 0;
    if (config.booth === "B") dial();
  });
  p.on("connection", c => { if (peer === p) attach(c); });
  p.on("disconnected", () => { if (peer === p) restartLater(); });
  p.on("error", e => {
    if (peer !== p) return;
    if (e.type === "peer-unavailable") { retryDial(); return; }
    if (conn && conn.open) { restartLater(); return; }
    if (e.type === "unavailable-id") {
      setStatus(`ブース${config.booth}・部屋${config.room}は別のタブかPCで使用中です。そちらを閉じるか「設定」で変更してください`, "off");
    } else {
      setStatus(`仲介サーバーにつながりません（${e.type}）。少し待って自動で再試行します…`, "off");
    }
    restartLater();
  });
}

function dial() {
  clearTimeout(dialTimer);
  if (!peer || peer.destroyed || (conn && conn.open)) return;
  if (peer.disconnected) { retryDial(); return; }   // signalling is reconnecting; try again shortly
  // Drop the previous attempt first, so two attempts never compete.
  if (pending) { try { pending.close(); } catch {} }
  pending = peer.connect(otherId(), { reliable: true });
  attach(pending);
  dialTimer = setTimeout(onBlocked, 30000);   // cleared by retryDial when the partner is simply absent
}
// The two PCs found each other, but the network blocks direct traffic between them.
function onBlocked() {
  if (conn && conn.open) return;
  setStatus("相手は見つかりましたが、この回線では直接つながりません。2台を同じスマホのテザリングにつないでください", "off");
  retryDial();
}
function retryDial() {
  clearTimeout(dialTimer);
  if (config.booth === "B") dialTimer = setTimeout(dial, 3000);
}

function attach(c) {
  const p = peer;
  // Chrome reports "disconnected" after about 15s when no direct route works.
  c.on("iceStateChanged", state => {
    if (peer === p && !c.open && (state === "disconnected" || state === "failed")) onBlocked();
  });
  c.on("error", () => {});   // handled by the state change above and the dial timeout
  c.on("open", () => {
    if (peer !== p) return;
    if (c === pending) pending = null;
    if (conn && conn !== c) { try { conn.close(); } catch {} }
    conn = c;
    clearTimeout(dialTimer);
    setStatus("向かいの席とつながりました", "on");
    sendState();
  });
  c.on("data", onData);
  c.on("close", () => {
    if (conn !== c) return;
    conn = null;
    setStatus("向かいの席との接続が切れました。再接続中…", "off");
    retryDial();
  });
}

function send(msg) { if (conn && conn.open) conn.send(msg); }
function sendState() {
  const progress = mine ? QUESTIONS.length : (phase === "q" ? qIndex : 0);
  send({ t: "state", progress, answers: mine });
}

function onData(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.t === "reset") { if (phase !== "setup") resetSession(); return; }
  if (msg.t === "state") {
    partnerProgress = Math.max(0, Math.min(QUESTIONS.length, Number(msg.progress) || 0));
    if (msg.answers && typeof msg.answers === "object") {
      // Keep only known keys, as plain strings.
      theirs = Object.fromEntries(QUESTIONS.map(q => [q.key, String(msg.answers[q.key] ?? "").slice(0, q.max)]));
    }
    renderPips();
    if (mine && theirs && phase === "wait") renderMaking();
  }
}

function renderPips() {
  $("#pips").innerHTML = QUESTIONS.map((_, i) => `<i class="${i < partnerProgress ? "f" : ""}"></i>`).join("");
}

$("#to-setup").onclick = renderSetup;

// ---------- operator keys (only outside text fields) ----------
document.addEventListener("keydown", e => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "");
  if (typing || !e.shiftKey) return;
  if (e.key === "S") renderSetup();
  if (e.key === "R") { send({ t: "reset" }); resetSession(); }
  if (e.key === "P" && config.booth === "A" && mine && theirs) {
    renderReceipt(mine, theirs, nextReceiptNo()).then(() => window.print());
  }
});

// ---------- boot ----------
const SAMPLE_A = { name: "はると", nickname: "はるちゃん", memory: "文化祭の前日、徹夜で看板を塗ったこと", food: "からあげ", message: "いつも先に笑ってくれてありがとう", years: "3", oshi: "どんな話でも最後まで聞いてくれる" };
const SAMPLE_B = { name: "みさき", nickname: "みー", memory: "雨の帰り道に傘を一本だけ持ってた日", food: "いちご大福", message: "卒業しても、たまに電話する", years: "4", oshi: "いないと静かすぎる" };

if (params.has("preview")) {
  // Design preview: show a sample receipt on screen, no P2P.
  $("#print-root").classList.add("preview");
  renderReceipt(SAMPLE_A, SAMPLE_B, 42);
  $("#screen").remove();
} else {
  renderPips();
  // Skip the setup screen only when the URL itself names the booth.
  // Saved settings just prefill the form, so a plain URL always lets you choose A or B.
  const fixed = params.has("booth") && /^[AB]$/.test(config.booth) && config.room;
  if (fixed) { startPeer(); renderWelcome(); } else renderSetup();
}
