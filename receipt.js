// Builds the receipt HTML from both booths' answers.
// Pure module (no DOM access) so it can be tested in Node.

export const QUESTIONS = [
  { key: "name",     label: "相手の名前は？",            hint: "向かいに座っている人の名前",          type: "text",   max: 12 },
  { key: "nickname", label: "なんて呼んでる？",          hint: "ふだんの呼び方",                      type: "text",   max: 14 },
  { key: "memory",   label: "一番の思い出は？",          hint: "ふたりの、いちばんの思い出",          type: "area",   max: 60 },
  { key: "food",     label: "相手の好きな食べ物は？",    hint: "知っている範囲で",                    type: "text",   max: 20 },
  { key: "message",  label: "相手に今伝えたいひとことは？", hint: "明細に載って、相手に届きます",   type: "area",   max: 60 },
  { key: "years",    label: "出会ったのは何年前？",      hint: "だいたいでいい",                      type: "number", max: 2 },
  { key: "oshi",     label: "相手の推しポイントは？",    hint: "ここが好き、ここがすごい",            type: "area",   max: 40 },
];

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const pad = n => String(n).padStart(2, "0");
const WEEK = "日月火水木金土";

export function fmtDate(d) {
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}(${WEEK[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Days from `now` until local-date string "YYYY-MM-DD" (parsed as local, not UTC).
export function daysUntil(dateStr, now) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || "");
  if (!m) return null;
  const end = new Date(+m[1], +m[2] - 1, +m[3]);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((end - today) / 86400000);
}

function row(label, value) {
  return `<div class="r-row"><span class="r-k">${esc(label)}</span><span class="r-v">${esc(value || "―")}</span></div>`;
}
function block(label, value) {
  return `<div class="r-block"><div class="r-k">${esc(label)}</div><div class="r-text">${esc(value || "―")}</div></div>`;
}

// Deterministic barcode-looking bars from the receipt number.
function bars(no) {
  let s = 0;
  for (const ch of String(no)) s = (s * 31 + ch.charCodeAt(0)) % 2147483647;
  s = s || 7;
  let out = "";
  for (let i = 0; i < 46; i++) {
    s = (s * 16807) % 2147483647;
    out += `<i style="width:${1 + (s % 3)}px;margin-right:${1 + ((s >> 3) % 2)}px"></i>`;
  }
  return out;
}

/**
 * a, b: answers written BY booth A and BY booth B (each is about the other person).
 * So A's real name is b.name, and what is said about A comes from b.
 */
export function buildReceipt({ a, b, config = {}, now = new Date(), no = 1 }) {
  const nameA = b.name || "Aさん";
  const nameB = a.name || "Bさん";
  const store = config.store || "ふたりの日々 商店";
  const num = String(no).padStart(4, "0");

  const about = (subject, writer, w) => `
    <div class="r-sec">■ ${esc(subject)} 様 ご利用分</div>
    <div class="r-from">${esc(writer)} 様 調べ</div>
    ${row("呼ばれ方", w.nickname)}
    ${row("好物", w.food)}
    ${block("推しポイント", w.oshi)}
    ${block(`${writer} 様より`, w.message ? `「${w.message}」` : "")}
  `;

  // Each booth answered "how many years ago did we meet". Show one line if they agree,
  // otherwise both memories side by side (the mismatch is part of the fun).
  const fy = y => (y === "" || y == null ? "" : `約${y}年`);
  const yearsLine = (a.years !== "" && a.years != null && String(a.years) === String(b.years))
    ? row("出会ってから", fy(a.years))
    : row(`${nameA} 様の記憶`, fy(a.years)) + row(`${nameB} 様の記憶`, fy(b.years));

  const left = daysUntil(config.expiry, now);
  const expiry = left == null ? "" : `
    <div class="r-hr2"></div>
    <div class="r-center r-small">この日々の有効期限</div>
    <div class="r-center r-big">${esc(config.expiry.replace(/-/g, "/"))}</div>
    ${row("残り", left >= 0 ? `${left} 日` : "期限切れ")}
  `;

  return `
  <div class="receipt" data-paper="${esc(config.paper || 58)}">
    <div class="r-center r-title">ご 利 用 明 細</div>
    <div class="r-center">${esc(store)}</div>
    <div class="r-row r-small"><span>${fmtDate(now)}</span><span>No.${num}</span></div>
    <div class="r-hr2"></div>
    <div class="r-center r-names">${esc(nameA)} 様 × ${esc(nameB)} 様</div>
    <div class="r-hr"></div>
    ${about(nameA, nameB, b)}
    <div class="r-hr"></div>
    ${about(nameB, nameA, a)}
    <div class="r-hr"></div>
    <div class="r-sec">■ ふたりの共通品目</div>
    ${yearsLine}
    ${block(`一番の思い出（${nameA} 様）`, a.memory)}
    ${block(`一番の思い出（${nameB} 様）`, b.memory)}
    ${expiry}
    <div class="r-hr2"></div>
    ${row("お支払い", "次回ご来店時")}
    <div class="r-center r-small">次回ご来店予定</div>
    <div class="r-center r-big r-blank">____年__月__日</div>
    <div class="r-center r-small">場所 ______________</div>
    <div class="r-hr2"></div>
    <div class="r-note">※本明細は感熱紙です。<br>時間とともに薄れます。<br>薄れる前に、また会いましょう。</div>
    <div class="r-bars">${bars(num + nameA + nameB)}</div>
    <div class="r-center r-small">No.${num}</div>
  </div>`;
}
