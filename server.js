// Math Race server: zero dependencies. Static files + REST + Server-Sent Events.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, "public");
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_ROOMS = 1000, MAX_PLAYERS = 80;
const rooms = new Map();

const rid = () => crypto.randomBytes(12).toString("hex");
const cleanName = s => String(s || "").replace(/\s+/g, " ").trim().slice(0, 14) || "Player";
function newCode() {
  for (;;) {
    let c = "";
    for (let i = 0; i < 5; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}
function sse(p, ev, data) {
  if (p.res) { try { p.res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch (e) {} }
}
function all(room, ev, data) { for (const p of room.players.values()) sse(p, ev, data); }
const racers = room => [...room.players.values()].filter(p => p.playing);
const board = room => racers(room).map(p => ({ id: p.pid, name: p.name, score: p.score, correct: p.correct, wrong: p.wrong }));
const lobbyMsg = room => ({ players: racers(room).map(p => ({ id: p.pid, name: p.name })), settings: room.settings });
const sendLobby = room => all(room, "lobby", lobbyMsg(room));

function closeRoom(room) {
  all(room, "closed", {});
  for (const p of room.players.values()) { try { p.res && p.res.end(); } catch (e) {} }
  clearTimeout(room.endTimer);
  rooms.delete(room.code);
}
function scheduleLb(room) {
  if (room.lbTimer) return;
  room.lbTimer = setTimeout(() => { room.lbTimer = null; all(room, "lb", { players: board(room) }); }, 200);
}
function endGame(room) {
  if (room.phase !== "playing") return;
  room.phase = "results";
  all(room, "end", { players: board(room) });
}

function body(req) {
  return new Promise((resolve, reject) => {
    let d = "";
    req.on("data", c => { d += c; if (d.length > 4096) { reject(new Error("too big")); req.destroy(); } });
    req.on("end", () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
  });
}
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
const find = (code, id) => {
  const room = rooms.get(String(code || "").toUpperCase());
  if (!room) return {};
  const player = room.players.get(String(id || ""));
  return { room, player };
};

async function api(req, res, url) {
  const route = url.pathname.slice(5);

  if (req.method === "GET" && route === "events") {
    const { room, player } = find(url.searchParams.get("code"), url.searchParams.get("id"));
    if (!room || !player) { res.writeHead(404); return res.end(); }
    if (player.res) { try { player.res.end(); } catch (e) {} }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write("retry: 2000\n\n");
    player.res = res;
    clearTimeout(player.dropTimer);
    const ka = setInterval(() => { try { res.write(": ka\n\n"); } catch (e) {} }, 15000);
    req.on("close", () => {
      clearInterval(ka);
      if (player.res !== res) return;
      player.res = null;
      if (player.isHost) {
        player.dropTimer = setTimeout(() => { if (!player.res && rooms.has(room.code)) closeRoom(room); }, 30000);
      } else if (room.phase !== "playing") {
        player.dropTimer = setTimeout(() => {
          if (!player.res && room.players.get(player.id) === player) { room.players.delete(player.id); sendLobby(room); }
        }, 8000);
      }
    });
    if (room.phase === "lobby") sse(player, "lobby", lobbyMsg(room));
    else if (room.phase === "results") sse(player, "end", { players: board(room) });
    else sse(player, "lb", { players: board(room) });
    return;
  }

  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  let b;
  try { b = await body(req); } catch (e) { return json(res, 400, { error: "Bad request" }); }

  if (route === "create") {
    if (rooms.size >= MAX_ROOMS) return json(res, 503, { error: "Server is busy, try again soon" });
    const code = newCode();
    const hostPlays = b.hostPlays !== false;
    const room = { code, created: Date.now(), phase: "lobby", settings: { op: "mix", lvl: 2, dur: 60 }, players: new Map(), hostPlays, endTimer: null, lbTimer: null, seed: 0 };
    const p = { id: rid(), pid: rid().slice(0, 6), name: cleanName(b.name), isHost: true, playing: hostPlays, score: 0, correct: 0, wrong: 0, n: 0, res: null };
    room.players.set(p.id, p);
    rooms.set(code, room);
    return json(res, 200, { code, id: p.id, pid: p.pid, name: p.name });
  }

  if (route === "join") {
    const room = rooms.get(String(b.code || "").toUpperCase());
    if (!room) return json(res, 404, { error: "No game found with that code" });
    if (room.phase === "playing") return json(res, 409, { error: "That game already started" });
    if (room.players.size >= MAX_PLAYERS) return json(res, 409, { error: "Room is full" });
    let nm = cleanName(b.name);
    const taken = new Set(racers(room).map(p => p.name.toLowerCase()));
    const base = nm; let i = 2;
    while (taken.has(nm.toLowerCase())) nm = base.slice(0, 11) + " " + (i++);
    const p = { id: rid(), pid: rid().slice(0, 6), name: nm, isHost: false, playing: true, score: 0, correct: 0, wrong: 0, n: 0, res: null };
    room.players.set(p.id, p);
    p.dropTimer = setTimeout(() => { if (!p.res && room.players.get(p.id) === p) { room.players.delete(p.id); sendLobby(room); } }, 15000);
    sendLobby(room);
    return json(res, 200, { code: room.code, id: p.id, pid: p.pid, name: p.name });
  }

  const { room, player } = find(b.code, b.id);
  if (!room || !player) return json(res, 404, { error: "Game not found" });

  if (route === "settings" && player.isHost && room.phase !== "playing") {
    const op = ["add", "sub", "mul", "div", "mix"].includes(b.op) ? b.op : "mix";
    const lvl = [1, 2, 3].includes(+b.lvl) ? +b.lvl : 2;
    const dur = [45, 60, 90, 180].includes(+b.dur) ? +b.dur : 60;
    room.settings = { op, lvl, dur };
    player.playing = b.hostPlays !== false;
    sendLobby(room);
    return json(res, 200, {});
  }

  if (route === "start" && player.isHost && room.phase !== "playing") {
    const rs = racers(room);
    if (!rs.length) return json(res, 400, { error: "Need at least one player" });
    room.phase = "playing";
    room.seed = crypto.randomInt(2 ** 31);
    for (const p of rs) { p.score = 0; p.correct = 0; p.wrong = 0; p.n = 0; }
    for (const p of room.players.values()) sse(p, "start", { seed: room.seed, settings: room.settings, spectate: !p.playing });
    clearTimeout(room.endTimer);
    room.endTimer = setTimeout(() => endGame(room), (3 + room.settings.dur) * 1000 + 3000);
    return json(res, 200, {});
  }

  if (route === "score" && room.phase === "playing" && player.playing) {
    const n = (b.correct | 0) + (b.wrong | 0);
    if (n >= player.n) {
      player.n = n;
      player.score = Math.max(0, Math.min(200000, b.score | 0));
      player.correct = Math.max(0, b.correct | 0);
      player.wrong = Math.max(0, b.wrong | 0);
      scheduleLb(room);
    }
    return json(res, 200, {});
  }

  if (route === "again" && player.isHost && room.phase === "results") {
    room.phase = "lobby";
    for (const [id, p] of room.players) if (!p.res && !p.isHost) room.players.delete(id);
    all(room, "reset", {});
    sendLobby(room);
    return json(res, 200, {});
  }

  if (route === "leave") {
    if (player.isHost) closeRoom(room);
    else { clearTimeout(player.dropTimer); try { player.res && player.res.end(); } catch (e) {} room.players.delete(player.id); sendLobby(room); }
    return json(res, 200, {});
  }

  return json(res, 400, { error: "Bad request" });
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const server = http.createServer((req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/healthz") { res.writeHead(200); return res.end("ok"); }
  if (url.pathname.startsWith("/api/")) return api(req, res, url).catch(() => { try { json(res, 500, { error: "Server error" }); } catch (e) {} });
  let f = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = path.normalize(path.join(PUBLIC, f));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  });
});
setInterval(() => { for (const r of rooms.values()) if (Date.now() - r.created > 3 * 3600 * 1000) closeRoom(r); }, 600000).unref();
server.listen(PORT, () => console.log("Math Race running on port " + PORT));
