"use strict";
/* ================================================================
   OPÉRATION CENDRE — Serveur LAN (Node.js + ws)
   Lancer :  node serveur.js   (port 3000 par défaut)
   ================================================================ */
const http = require("http");
const fs   = require("fs");
const path = require("path");
const os   = require("os");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;
const PUB  = path.join(__dirname, "public");

/* ---- serveur HTTP : sert le jeu ---- */
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  const f = path.join(PUB, path.normalize(p).replace(/^(\.\.[\/\\])+/, ""));
  if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); return res.end("404"); }
    const mime = { ".html":"text/html; charset=utf-8", ".js":"text/javascript", ".css":"text/css", ".png":"image/png" }[path.extname(f)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": mime });
    res.end(data);
  });
});

/* ---- état du match ---- */
const BOT_NAMES = ["K3v1n","Dread_59","xX_Fant0me_Xx","Baguette","Vortex","Rico","Zolt4n","Sn1p3ur","Mamba","Tonio","Requin","Cactus"];
const players = new Map();          // id -> {id, ws, name, team, state, loadout}
let nextId = 1, hostId = null;
let cfg = { map:"entrepot", diff:"soldat", target:30, bots:2 };
let started = false, over = false;
let score = { a:0, b:0 }, stats = {};

const send = (ws,o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
const bc = (o, exceptWs) => { const s = JSON.stringify(o);
  for (const p of players.values()) if (p.ws.readyState === 1 && p.ws !== exceptWs) p.ws.send(s); };

function botTeam(name){ const i = BOT_NAMES.indexOf(name); return (i >= 0 && i < cfg.bots) ? "A" : "B"; }
function teamOf(name){ for (const p of players.values()) if (p.name === name) return p.team; return botTeam(name); }
function ensureStat(n){ if (!stats[n]) stats[n] = { kills:0, deaths:0, team:teamOf(n) }; }
function initStats(){
  stats = {};
  for (const p of players.values()) stats[p.name] = { kills:0, deaths:0, team:p.team };
  for (let i = 0; i < cfg.bots*2; i++) stats[BOT_NAMES[i]] = { kills:0, deaths:0, team:i < cfg.bots ? "A" : "B" };
}
function lobby(){
  bc({ t:"lobby", started, cfg,
    players:[...players.values()].map(p => ({ id:p.id, name:p.name, team:p.team, host:p.id===hostId })) });
}
function onKill(killer, victim, weapon, head){
  if (over || !started) return;
  ensureStat(killer); ensureStat(victim);
  stats[victim].deaths++;
  const kT = teamOf(killer), vT = teamOf(victim);
  if (kT !== vT) { stats[killer].kills++; if (kT === "A") score.a++; else score.b++; }
  bc({ t:"kf", killer, victim, weapon, head:!!head, a:score.a, b:score.b });
  bc({ t:"score", a:score.a, b:score.b, stats });
  if (score.a >= cfg.target || score.b >= cfg.target) {
    over = true;
    bc({ t:"end", winner: score.a >= cfg.target ? "A" : "B" });
    setTimeout(() => { started = false; over = false; score = { a:0, b:0 }; initStats(); lobby(); }, 3500);
  }
}

/* ---- WebSocket ---- */
const wss = new WebSocket.Server({ server });
wss.on("connection", ws => {
  const id = nextId++;
  ws.on("message", raw => {
    let m; try { m = JSON.parse(raw); } catch(e) { return; }
    const me = players.get(id);
    switch (m.t) {

      case "join": {
        if (players.size >= 8) { send(ws, { t:"full" }); return ws.close(); }
        const nA = [...players.values()].filter(p => p.team==="A").length;
        const nB = [...players.values()].filter(p => p.team==="B").length;
        const team = nA <= nB ? "A" : "B";
        let base = String(m.name || "Joueur").slice(0,14).trim() || ("Joueur"+id);
        let name = base, k = 2;
        while ([...players.values()].some(p => p.name===name) || BOT_NAMES.includes(name)) name = base + k++;
        players.set(id, { id, ws, name, team, state:null, loadout:m.loadout || {} });
        if (hostId === null) hostId = id;
        ensureStat(name);
        send(ws, { t:"welcome", id, name, team, host:id===hostId, cfg, started, score, stats });
        console.log(`+ ${name} (équipe ${team}) — ${players.size} joueur(s)`);
        lobby();
        if (started) send(ws, { t:"start", cfg });
        break;
      }
      case "cfg":   if (id===hostId && !started) { Object.assign(cfg, m.cfg||{}); cfg.target=+cfg.target||30; cfg.bots=Math.max(0,Math.min(3,+cfg.bots||0)); lobby(); } break;
      case "start": if (id===hostId && !started) { started = true; over = false; score = { a:0, b:0 }; initStats();
                      console.log(`▶ Match lancé : ${cfg.map}, ${cfg.bots*2} bots, objectif ${cfg.target}`);
                      bc({ t:"score", a:0, b:0, stats }); bc({ t:"start", cfg }); lobby(); } break;
      case "state": if (me) me.state = m.s; break;
      case "shot": case "gren": bc(m, ws); break;

      case "hit": {
        if (!me || !started || over) break;
        const attacker = m.attacker === "me" ? me.name : String(m.attacker||"").replace(/^b:/, "");
        const dmg = Math.max(0, Math.min(200, +m.dmg||0));
        if (String(m.target).startsWith("p:")) {
          const tp = players.get(+String(m.target).slice(2));
          if (tp && tp !== me) send(tp.ws, { t:"hit", attacker, dmg, head:!!m.head, weapon:m.weapon||"?" });
        } else if (String(m.target).startsWith("bot:")) {
          const host = players.get(hostId);
          if (host) send(host.ws, { t:"bothit", attacker, attackerTeam:teamOf(attacker),
            idx:+String(m.target).slice(4), dmg, head:!!m.head, weapon:m.weapon||"?" });
        }
        break;
      }
      case "death":   if (me) onKill(String(m.killer||"?"), me.name, m.weapon||"?", m.head); break;
      case "botkill": if (id===hostId) onKill(String(m.killer||"?"), String(m.victim||"?"), m.weapon||"?", m.head); break;
      case "botstate": if (id===hostId) bc({ t:"botstate", b:m.b }, ws); break;
    }
  });

  ws.on("close", () => {
    const me = players.get(id);
    players.delete(id);
    if (me) { console.log(`- ${me.name} — ${players.size} joueur(s)`); bc({ t:"pleave", id, name:me.name }); }
    if (id === hostId) {
      hostId = players.size ? [...players.keys()][0] : null;
      if (hostId !== null) { const h = players.get(hostId); send(h.ws, { t:"sethost" }); console.log(`★ Nouvel hôte : ${h.name}`); }
      else { started = false; over = false; score = { a:0, b:0 }; }
    }
    lobby();
  });
});

/* ---- instantanés des positions, 15 Hz ---- */
setInterval(() => {
  if (!started) return;
  const list = [...players.values()].filter(p => p.state)
    .map(p => Object.assign({ id:p.id, name:p.name, team:p.team, loadout:p.loadout }, p.state));
  if (list.length) bc({ t:"snap", p:list, a:score.a, b:score.b });
}, 66);

/* ---- démarrage ---- */
server.listen(PORT, () => {
  console.log("=========================================");
  console.log("  OPÉRATION CENDRE — Serveur LAN");
  console.log("=========================================");
  console.log(`Sur ce PC     : http://localhost:${PORT}`);
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs))
    for (const i of ifs[name])
      if (i.family === "IPv4" && !i.internal)
        console.log(`Sur le réseau : http://${i.address}:${PORT}   (à donner aux autres joueurs)`);
  console.log("Ctrl+C pour arrêter.");
});
