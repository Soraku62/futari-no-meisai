// Booth app: two PCs (booth A / booth B) connected directly to each other (link.js).
// Each person answers questions about the other; booth A prints one shared receipt.
import { QUESTIONS, buildReceipt } from "./receipt.js?v=5";
import { halfUrls } from "./half.js?v=5";
import { createLink } from "./link.js?v=3";

const $ = s => document.querySelector(s);
const PRINT_DELAY_MS = 3500;
const NEXT_VISITOR_S = 90;  // done screen returns to the start by itself after this

// ---------- config (localStorage, overridable by URL params) ----------
const params = new URLSearchParams(location.search);
const DEFAULTS = { booth: "", room: "", expiry: "", paper: "58", print: "", store: "ふたりの日々 商店" };
function loadConfig() {
  let c = { ...DEFAULTS };
  try { Object.assign(c, JSON.parse(localStorage.getItem("sn-config") || "{}")); } catch {}
  for (const k of ["booth", "room", "expiry", "paper", "print", "store"]) if (params.has(k)) c[k] = params.get(k);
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
let round = 0;              // visitor pair number; keeps one pair's answers out of the next pair's receipt
let partnerRound = 0;
let nextTimer = null;
let halves = null;          // { A, B } links to the torn halves; made by booth A, shared with B

// ---------- screens ----------
function show(tplId) {
  const node = $(tplId).content.cloneNode(true);
  const main = $("#screen");
  main.replaceChildren(node);
  return main;
}

function renderSetup() {
  phase = "setup";
  clearInterval(nextTimer);
  stopLink();
  $("#bar").hidden = true;
  show("#tpl-setup");
  $("#f-booth").value = config.booth || "A";
  $("#f-room").value = config.room || String(Math.floor(1000 + Math.random() * 9000));
  $("#f-expiry").value = config.expiry || "";
  $("#f-paper").value = config.paper || "58";
  $("#f-print").value = config.print === "1" ? "1" : "";
  $("#f-store").value = config.store || DEFAULTS.store;
  $("#f-save").onclick = () => {
    const room = $("#f-room").value.replace(/[^0-9A-Za-z]/g, "");
    if (!room) { $("#f-room").focus(); return; }
    config = {
      booth: $("#f-booth").value, room,
      expiry: $("#f-expiry").value, paper: $("#f-paper").value, print: $("#f-print").value,
      store: $("#f-store").value.trim() || DEFAULTS.store,
    };
    saveConfig(config);
    startLink();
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
  if (config.booth === "A") {
    receiptNo = nextReceiptNo();
    halves = halfUrls({ a: mine, b: theirs, config, no: receiptNo, now: Date.now() }, location.href);
    sendState();
  }
  setTimeout(async () => {
    if (config.booth === "A" && config.print === "1" && !printed) { printed = true; await printReceipt(); }
    renderDone();
  }, PRINT_DELAY_MS);
}

function renderDone() {
  phase = "done";
  show("#tpl-done");
  // The partner already moved on to the next visitors, so follow.
  if (partnerRound > round) { nextVisitors(partnerRound); return; }
  renderQr();
  $("#finish").onclick = () => nextVisitors(round + 1);
  let left = NEXT_VISITOR_S;
  const tick = () => {
    $("#auto-next").textContent = `${left}秒後に、自動で最初の画面に戻ります`;
    if (left-- <= 0) nextVisitors(round + 1);
  };
  nextTimer = setInterval(tick, 1000);
  tick();
}

function renderQr() {
  const url = halves?.[config.booth], box = $("#qr");
  if (!url || !box) return;
  const qr = qrcode(0, "L");
  qr.addData(url);
  qr.make();
  box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
}

// Back to the start screen for the next pair. The link to the other booth stays up;
// our new round number tells the partner's done screen to follow.
function nextVisitors(toRound) {
  resetSession(toRound);
  sendState();
}

function resetSession(toRound) {
  clearInterval(nextTimer);
  round = toRound;
  qIndex = 0; answers = {}; mine = null; theirs = null; partnerProgress = 0; printed = false; halves = null;
  $("#print-root").replaceChildren();
  renderPips();
  renderWelcome();
}

// ---------- printing (off unless print=1) ----------
let receiptNo = 0;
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
  await renderReceipt(mine, theirs, receiptNo);
  window.print();
}

// ---------- link to the other booth (see link.js) ----------
let link = null;

function setStatus(text, state) {
  $("#status").textContent = text;
  $("#dot").className = "dot " + (state || "");
}

const STATUS = {
  waiting: () => [`ブース${config.booth}・部屋${config.room}：相手を待っています…`],
  connecting: () => ["相手を見つけました。つないでいます…"],
  open: () => ["向かいの席とつながりました", "on"],
  lost: () => ["向かいの席との接続が切れました。再接続中…", "off"],
  relay: () => ["向かいの席とつながりました（中継）", "on"],
  offline: () => ["インターネットにつながりません。自動で再試行します…", "off"],
  replaced: () => [`ブース${config.booth}を別の画面で開いたので、この画面は止めました。使うなら再読み込みしてください`, "off"],
};

function stopLink() { if (link) link.stop(); link = null; }
function startLink() {
  stopLink();
  if (!window.mqtt || !window.crypto?.subtle) { setStatus("通信を始められません（httpsのURLで開いてください）", "off"); return; }
  link = createLink({
    room: config.room, booth: config.booth,
    onStatus: kind => setStatus(...STATUS[kind]()),
    onOpen: sendState,
    onData,
  });
}

function send(msg) { if (link) link.send(msg); }
function sendState() {
  const progress = mine ? QUESTIONS.length : (phase === "q" ? qIndex : 0);
  // Once printed, the answers are finished with: never offer them to a later session.
  send({ t: "state", round, progress, answers: phase === "done" ? null : mine, halves });
}

function onData(msg) {
  if (!msg || typeof msg !== "object") return;
  const theirRound = Number(msg.round) || 0;
  if (msg.t === "reset") {    // operator reset: applies on any screen
    partnerRound = theirRound;
    if (phase !== "setup") resetSession(theirRound);
    return;
  }
  if (msg.t !== "state") return;
  partnerRound = theirRound;
  if (theirRound < round) { sendState(); return; }   // partner is behind (e.g. reloaded): tell them where we are
  if (theirRound > round) {
    if (phase === "making") return;                  // print first; renderDone then follows
    if (phase === "done") { resetSession(theirRound); sendState(); }
    else { round = theirRound; sendState(); }        // we are the one who reloaded: keep what we typed
  }
  if (config.booth === "B" && mine && msg.halves?.B?.startsWith(new URL("half.html#", location.href).href)) {
    halves = { B: msg.halves.B };
    renderQr();
  }
  if (phase === "making" || phase === "done") return;
  partnerProgress = Math.max(0, Math.min(QUESTIONS.length, Number(msg.progress) || 0));
  theirs = msg.answers && typeof msg.answers === "object"
    // Keep only known keys, as plain strings.
    ? Object.fromEntries(QUESTIONS.map(q => [q.key, String(msg.answers[q.key] ?? "").slice(0, q.max)]))
    : null;
  renderPips();
  if (mine && theirs && phase === "wait") renderMaking();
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
  if (e.key === "R" && phase !== "setup") { resetSession(round + 1); send({ t: "reset", round }); }
  if (e.key === "P" && config.booth === "A" && mine && theirs) {
    renderReceipt(mine, theirs, receiptNo).then(() => window.print());
  }
});

// ---------- keep the screen awake: a sleeping PC drops the link ----------
async function stayAwake() {
  try { if (document.visibilityState === "visible") await navigator.wakeLock.request("screen"); } catch {}
}
document.addEventListener("visibilitychange", stayAwake);

// ---------- boot ----------
const SAMPLE_A = { name: "はると", nickname: "はるちゃん", memory: "文化祭の前日、徹夜で看板を塗ったこと", food: "からあげ", message: "いつも先に笑ってくれてありがとう", years: "3", oshi: "どんな話でも最後まで聞いてくれる" };
const SAMPLE_B = { name: "みさき", nickname: "みー", memory: "雨の帰り道に傘を一本だけ持ってた日", food: "いちご大福", message: "卒業しても、たまに電話する", years: "4", oshi: "いないと静かすぎる" };

if (params.has("preview")) {
  // Design preview: show a sample receipt on screen, no P2P.
  $("#print-root").classList.add("preview");
  renderReceipt(SAMPLE_A, SAMPLE_B, 42);
  $("#screen").remove();
} else {
  stayAwake();
  renderPips();
  // Skip the setup screen only when the URL itself names the booth.
  // Saved settings just prefill the form, so a plain URL always lets you choose A or B.
  const fixed = params.has("booth") && /^[AB]$/.test(config.booth) && config.room;
  if (fixed) { startLink(); renderWelcome(); } else renderSetup();
}
