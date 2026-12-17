// One torn half of the receipt, as a picture on the visitor's phone.
// All data sits in the URL after "#", which browsers never send to the server, so nothing is stored anywhere.
// Booth A takes the top half (what B wrote), booth B the bottom half (what A wrote): an exchange of words.
import { daysUntil, fmtDate } from "./receipt.js?v=5";

const SEP = "\u0001";
const FIELDS = ["side", "no", "at", "store", "expiry", "nameA", "nameB", "nickname", "food", "oshi", "message", "memory", "years"];

// UTF-16 + base64url: compact for Japanese and readable by every phone browser.
function encode(o) {
  const s = FIELDS.map(k => String(o[k] ?? "").replaceAll(SEP, " ")).join(SEP);
  let bin = "";
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); bin += String.fromCharCode(c >> 8, c & 255); }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decode(hash) {
  const bin = atob(hash.replace(/-/g, "+").replace(/_/g, "/"));
  let s = "";
  for (let i = 0; i + 1 < bin.length; i += 2) s += String.fromCharCode(bin.charCodeAt(i) << 8 | bin.charCodeAt(i + 1));
  const v = s.split(SEP);
  if (v.length !== FIELDS.length || !/^[AB]$/.test(v[0])) throw new Error("bad data");
  return Object.fromEntries(FIELDS.map((k, i) => [k, v[i]]));
}

// a, b: answers written BY booth A and BY booth B (so A's name is b.name).
export function halfUrls({ a, b, config, no, now }, base) {
  const common = { no, at: Math.floor(now / 60000), store: config.store, expiry: config.expiry, nameA: b.name, nameB: a.name };
  const url = (side, w) => new URL("half.html", base).href + "#" + encode({ ...w, ...common, side });
  return { A: url("A", b), B: url("B", a) };
}

// ---------- drawing ----------
const W = 720, PAD = 48, M = 40, INNER = W - PAD * 2;   // paper width, paper padding, margin around the paper
const FONT = '"BIZ UDGothic","Hiragino Sans","Noto Sans JP",sans-serif';
const TEAR_H = 92;                                       // height of the line that gets torn

function rng(seed) {
  let s = 7;
  for (const ch of seed) s = (s * 31 + ch.codePointAt(0)) % 2147483647;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
// Same seed on both phones, so the two edges fit together.
function tearLine(d) {
  const r = rng(d.no + d.at + d.nameA + d.nameB), pts = [], tilt = (r() - .5) * 30;
  for (let x = 0; x < W; x += 7 + r() * 13) pts.push([x, tilt * (x / W - .5) + Math.sin(x / 90 + r()) * 7 + (r() - .5) * 13]);
  pts.push([W, tilt / 2]);
  return pts;
}

// Draws the content (or only measures it when paint is false) and returns its height.
function layout(g, d, paint) {
  let y = 0;
  const font = (size, bold) => { g.font = `${bold ? 700 : 400} ${size}px ${FONT}`; };
  const put = (t, x, size, align = "left") => { if (paint) { g.textAlign = align; g.textBaseline = "middle"; g.fillText(t, x, y + size * .75); } };
  const fit = (t, size, bold, max) => { font(size, bold); while (size > 14 && g.measureText(t).width > max) font(--size, bold); return size; };
  const center = (t, size = 28, bold = false) => { size = fit(t, size, bold, INNER); put(t, W / 2, size, "center"); y += size * 1.5; };
  const row = (k, v, bold = true, size = 28) => {
    font(size, false); put(k, PAD, size);
    const room = INNER - g.measureText(k).width - 20;
    fit(v, size, bold, room); put(v, W - PAD, size, "right"); y += size * 1.6;
  };
  const text = (t, size = 32) => {
    font(size, true);
    let line = "";
    for (const ch of t) {
      if (line && g.measureText(line + ch).width > INNER - 24) { put(line, PAD + 24, size); y += size * 1.5; line = ""; }
      line += ch;
    }
    put(line, PAD + 24, size); y += size * 1.5;
  };
  const label = t => { const s = fit(t, 26, false, INNER); put(t, PAD, s); y += 40; };
  const hr = (double = false) => {
    y += 16;
    if (paint) {
      g.lineWidth = 2; g.setLineDash(double ? [] : [8, 6]);
      for (const o of double ? [0, 6] : [0]) { g.beginPath(); g.moveTo(PAD, y + o); g.lineTo(W - PAD, y + o); g.stroke(); }
      g.setLineDash([]);
    }
    y += 22;
  };
  const gap = n => { y += n; };
  const tornLine = () => {          // the middle of this line is where the paper is torn
    font(52, true);
    if (paint) { g.textBaseline = "middle"; g.textAlign = "left"; g.fillText("合計", PAD, y + TEAR_H / 2); g.textAlign = "right"; g.fillText("ふたり分", W - PAD, y + TEAR_H / 2); }
    y += TEAR_H;
  };

  const no = "No." + d.no.padStart(4, "0"), now = new Date(+d.at * 60000);
  const me = d.side === "A" ? d.nameA : d.nameB, writer = d.side === "A" ? d.nameB : d.nameA;
  const about = () => {
    label(`■ ${me} 様 ご利用分（${writer} 様 調べ）`);
    row("呼ばれ方", d.nickname); row("好物", d.food);
    gap(8); label("推しポイント"); text(d.oshi);
    gap(8); label(`${writer} 様より`); text(`「${d.message}」`);
  };
  const shared = () => {
    label(`一番の思い出（${writer} 様）`); text(d.memory);
    gap(8); row("出会ってから", `約${d.years}年`);
  };

  if (d.side === "A") {
    gap(44);
    center("ご 利 用 明 細", 46, true); center(d.store);
    row(fmtDate(now), no, false, 24); hr(true);
    center(`${d.nameA} 様 × ${d.nameB} 様`, 36, true); hr();
    about(); hr(); shared(); hr(true);
    tornLine();
  } else {
    tornLine();
    hr(true); shared(); hr(); about();
    const left = daysUntil(d.expiry, now);
    if (left != null) {
      hr(true); center("この日々の有効期限", 24); center(d.expiry.replace(/-/g, "/"), 46, true);
      row("残り", left >= 0 ? `${left} 日` : "期限切れ");
    }
    hr(true); row("お支払い", "次回ご来店時"); gap(8);
    center("次回ご来店予定", 24); gap(6); center("____年__月__日", 42, true); hr(true);
    center("※この明細は半分です。", 24); center("もう半分は、向かいの人が持っています。", 24); gap(16);
    const r = rng(no + d.nameA + d.nameB);
    for (let x = 190; x < W - 190;) { const w = 3 + Math.floor(r() * 3) * 3; if (paint) g.fillRect(x, y, w, 70); x += w + 3 + Math.floor(r() * 2) * 3; }
    y += 84; center(`${fmtDate(now)}  ${no}`, 24); gap(28);
  }
  return y;
}

export async function drawHalf(d) {
  // Ask only for the characters we need; carry on with the phone's own font if the download is slow.
  const all = Object.values(d).join("") + "ご利用明細様分調べ呼ばれ方好物推しポイントより一番の思い出会ってから約年合計ふたり残日";
  await Promise.race([
    Promise.all([400, 700].map(w => document.fonts.load(`${w} 28px "BIZ UDGothic"`, all))).catch(() => {}),
    new Promise(done => setTimeout(done, 4000)),
  ]);
  const c = document.createElement("canvas"), g = c.getContext("2d");
  const h = Math.ceil(layout(g, d, false));
  const tear = tearLine(d), top = d.side === "A";
  const edge = top ? h - TEAR_H / 2 : TEAR_H / 2;
  // Trim the side of the torn line that belongs to the other half.
  const shift = top ? 0 : TEAR_H / 2 - 34;
  c.width = W + M * 2;
  c.height = Math.ceil((top ? edge + 34 : h - shift) + M * 2);
  g.fillStyle = "#12141c"; g.fillRect(0, 0, c.width, c.height);
  g.translate(M, M - shift);

  const paper = off => {
    g.beginPath();
    tear.forEach(([x, dy], i) => g[i ? "lineTo" : "moveTo"](x, edge + dy + off));
    g.lineTo(W, top ? 0 : h); g.lineTo(0, top ? 0 : h); g.closePath();
  };
  // Grey-white fibres show along the rip, then the paper itself.
  g.fillStyle = "#cfcdc6"; paper(top ? 5 : -5); g.fill();
  g.fillStyle = "#fff"; paper(0); g.fill();
  g.save(); paper(0); g.clip();
  g.fillStyle = g.strokeStyle = "#111";
  layout(g, d, true);
  g.restore();
  return c;
}
