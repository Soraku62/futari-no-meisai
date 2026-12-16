// Link between the two booths.
//  1. Rendezvous: both PCs post small encrypted notes on public MQTT brokers (like a shared notice board).
//     Two brokers are used at once, so one being down or busy does not matter.
//  2. Direct line: booth B sends a WebRTC offer, booth A answers, and then data flows PC to PC.
//  3. Relay: if the network blocks the direct line, the same encrypted notes carry the data instead.

const BROKERS = ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt"];
const ICE_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
const HELLO_MS = 3000;       // how often to say "I'm here" until connected
const ATTEMPT_MS = 10000;    // switch to the relay if the direct line is not up after this
const RESEND_MS = 2000;      // relay: repeat a message until the partner confirms it
const SILENCE_MS = 20000;    // relay: partner is gone after this much silence
const GATHER_MS = 2500;      // wait this long for our own network addresses
const DROP_MS = 6000;        // tolerate short network hiccups before declaring the line dead

const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
const randomId = () => hex(crypto.getRandomValues(new Uint8Array(8)));

// The room number gives both the notice-board name and the encryption key.
async function deriveRoom(room) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey("raw", enc.encode(room), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode("sinkingnight-v2"), iterations: 200000 }, base, 384));
  const key = await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, topic: "sinkingnight/v2/" + hex(bits.slice(32)) };
}

// onStatus(kind): waiting | connecting | open | relay | lost | offline | replaced
export function createLink({ room, booth, onStatus, onOpen, onData }) {
  const sid = randomId();      // identifies this page load
  const born = Date.now();
  const seen = new Set();      // note ids, because each note arrives once per broker
  let clients = [], secret = null, stopped = false, status = "";
  let partner = null;          // { sid, born } of the booth we are talking to
  let pc = null, dc = null, pcId = "", openedAt = 0;
  let helloTimer = null, attemptTimer = null, dropTimer = null, lastReply = 0;
  let relay = null;            // { rid, queue, sent, got, heard, timer } while relaying

  const isDirect = () => !!dc && dc.readyState === "open";
  const isOpen = () => isDirect() || !!relay;
  const setStatus = s => { if (!stopped && s !== status) { status = s; onStatus(s); } };

  // ----- notes on the brokers -----
  async function post(note) {
    if (stopped || !secret) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify({ ...note, id: randomId(), from: sid, booth, born }));
    const box = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, secret.key, plain));
    const packet = new Uint8Array(12 + box.length);
    packet.set(iv); packet.set(box, 12);
    for (const c of clients) if (c.connected) c.publish(secret.topic, packet);
  }
  async function receive(packet) {
    let n;
    try {
      const raw = new Uint8Array(packet);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, secret.key, raw.slice(12));
      n = JSON.parse(new TextDecoder().decode(plain));
    } catch { return; }        // not ours, or damaged
    if (stopped || n.from === sid || seen.has(n.id)) return;
    seen.add(n.id);
    if (seen.size > 500) seen.delete(seen.values().next().value);

    if (n.booth === booth) {
      // Same booth opened twice: the newest screen wins, the older one steps aside.
      if (n.born > born || (n.born === born && n.from > sid)) { setStatus("replaced"); stop(); }
      else if (n.t === "hello") hello(true);
      return;
    }
    if (relay && n.from === partner?.sid) relay.heard = Date.now();
    if (n.t === "hello") onHello(n);
    else if (n.to === sid && n.t === "relay") onRelayNote(n);
    else if (n.to === sid && n.t === "ack") {
      if (relay?.rid === n.rid && relay.queue[0]?.seq === n.seq) { relay.queue.shift(); pump(); }
    }
    else if (n.to === sid && n.t === "offer" && booth === "A") answer(n);
    else if (n.to === sid && n.t === "answer" && n.pcId === pcId && pc?.signalingState === "have-local-offer") {
      pc.setRemoteDescription(n.sdp).catch(() => fail("lost"));
    }
  }
  function hello(isReply) {
    if (isReply) { if (Date.now() - lastReply < 1000) return; lastReply = Date.now(); }
    post({ t: "hello", up: isOpen() });
  }
  function onHello(n) {
    if (partner && n.from !== partner.sid && n.born < partner.born) return;   // an older, replaced screen
    const isNew = !partner || partner.sid !== n.from;
    // The partner says it has no line although we think we do: our line is stale.
    const stale = isOpen() && !n.up && Date.now() - openedAt > 5000;
    if (booth === "A") {
      if (isNew && isOpen()) dropLine();
      if (stale) dropLine();
      partner = { sid: n.from, born: n.born };
      if (!isOpen()) hello(true);
    } else if (isNew || stale || (!pc && !relay)) {
      partner = { sid: n.from, born: n.born };
      offer();
    }
  }

  // ----- direct line -----
  function dropLine() {
    clearTimeout(attemptTimer); clearTimeout(dropTimer);
    if (relay) clearInterval(relay.timer);
    const old = pc;
    pc = null; dc = null; pcId = ""; relay = null;
    if (old) old.close();
  }
  function fail(kind) { dropLine(); partner = null; setStatus(kind); }

  function newLine(id) {
    dropLine();
    const me = pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pcId = id;
    setStatus("connecting");
    attemptTimer = setTimeout(() => { if (pc === me && !isOpen()) startRelay(id); }, ATTEMPT_MS);
    me.onconnectionstatechange = () => {
      if (pc !== me) return;
      clearTimeout(dropTimer);
      if (me.connectionState === "failed") { if (dc?.wasOpen) fail("lost"); else startRelay(id); }
      if (me.connectionState === "disconnected" && dc?.wasOpen) dropTimer = setTimeout(() => { if (pc === me) fail("lost"); }, DROP_MS);
    };
    return me;
  }
  function useChannel(me, channel) {
    dc = channel;
    channel.onopen = () => {
      if (pc !== me) return;
      clearTimeout(attemptTimer);
      channel.wasOpen = true; openedAt = Date.now();
      setStatus("open");
      onOpen();
    };
    channel.onclose = () => { if (pc === me) fail("lost"); };
    channel.onmessage = e => { if (pc === me) { let m; try { m = JSON.parse(e.data); } catch { return; } onData(m); } };
  }
  function gathered(me) {
    if (me.iceGatheringState === "complete") return Promise.resolve();
    return new Promise(done => {
      setTimeout(done, GATHER_MS);
      me.addEventListener("icegatheringstatechange", () => { if (me.iceGatheringState === "complete") done(); });
    });
  }
  async function offer() {
    const to = partner.sid, me = newLine(randomId()), id = pcId;
    try {
      useChannel(me, me.createDataChannel("booth"));
      await me.setLocalDescription(await me.createOffer());
      await gathered(me);
      if (pc === me) post({ t: "offer", to, pcId: id, sdp: me.localDescription.toJSON() });
    } catch { if (pc === me) fail("lost"); }
  }
  async function answer(n) {
    partner = { sid: n.from, born: n.born };
    const me = newLine(n.pcId);
    try {
      me.ondatachannel = e => { if (pc === me) useChannel(me, e.channel); };
      await me.setRemoteDescription(n.sdp);
      await me.setLocalDescription(await me.createAnswer());
      await gathered(me);
      if (pc === me) post({ t: "answer", to: n.from, pcId: n.pcId, sdp: me.localDescription.toJSON() });
    } catch { if (pc === me) fail("lost"); }
  }

  // ----- relay over the brokers (only when the direct line is impossible) -----
  // Brokers may lose a note, so each message is repeated until confirmed, one at a time and in order.
  function startRelay(rid) {
    const to = partner;
    dropLine();
    partner = to;
    openedAt = Date.now();
    relay = { rid, queue: [], sent: 0, got: 0, heard: Date.now(), timer: setInterval(() => {
      if (Date.now() - relay.heard > SILENCE_MS) fail("lost"); else pump();
    }, RESEND_MS) };
    setStatus("relay");
    onOpen();                  // the app queues its current state, which also tells the partner to relay
  }
  function pump() {
    const m = relay?.queue[0];
    if (m) post({ t: "relay", to: partner.sid, rid: relay.rid, seq: m.seq, msg: m.msg });
  }
  function onRelayNote(n) {
    if (partner && n.from !== partner.sid) return;
    if (relay?.rid !== n.rid) {
      if (n.seq !== 1 || isDirect()) return;   // leftover from an earlier relay session
      partner = { sid: n.from, born: n.born };
      startRelay(n.rid);
    }
    post({ t: "ack", to: n.from, rid: n.rid, seq: n.seq });
    if (n.seq !== relay.got + 1) return;       // a repeat we already handled
    relay.got = n.seq;
    onData(n.msg);
  }

  // ----- lifecycle -----
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(helloTimer);
    dropLine();
    for (const c of clients) c.end(true);
    clients = [];
  }
  async function start() {
    onStatus("waiting");
    secret = await deriveRoom(room);
    if (stopped) return;
    for (const url of BROKERS) {
      const c = window.mqtt.connect(url, { clientId: "sn" + randomId(), reconnectPeriod: 5000, connectTimeout: 10000, keepalive: 30 });
      c.on("connect", () => c.subscribe(secret.topic, () => hello(false)));
      c.on("message", (_, packet) => receive(packet));
      c.on("error", () => {});   // mqtt.js retries by itself
      clients.push(c);
    }
    let offlineTicks = 0;
    helloTimer = setInterval(() => {
      if (isDirect()) return;
      offlineTicks = clients.some(c => c.connected) ? 0 : offlineTicks + 1;
      if (relay) { hello(false); return; }     // heartbeat, so the partner knows we are here
      if (offlineTicks >= 3) setStatus("offline");
      else if (status === "offline" && !offlineTicks) setStatus("waiting");
      hello(false);
    }, HELLO_MS);
  }
  start();

  return {
    stop,
    send(msg) {
      if (isDirect()) dc.send(JSON.stringify(msg));
      else if (relay) { relay.queue.push({ seq: ++relay.sent, msg }); if (relay.queue.length === 1) pump(); }
    },
  };
}
