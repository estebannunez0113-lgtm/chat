const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const path = require("path");
const fs = require("fs");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const PORT = process.env.PORT || 3000;
const clients = new Map();

const MEMORY_FILE = path.join(__dirname, "chat_memory.json");
const MAX_MESSAGES = 5000;

function loadHistory() {
  try {
    if (!fs.existsSync(MEMORY_FILE)) {
      fs.writeFileSync(MEMORY_FILE, JSON.stringify({ messages: [] }, null, 2));
      return [];
    }
    const saved = JSON.parse(fs.readFileSync(MEMORY_FILE, "utf8"));
    return Array.isArray(saved.messages) ? saved.messages.slice(-MAX_MESSAGES) : [];
  } catch (error) {
    console.error("Could not load chat memory:", error.message);
    return [];
  }
}

const history = loadHistory();

function saveHistory() {
  const temporaryFile = MEMORY_FILE + ".tmp";
  try {
    fs.writeFileSync(temporaryFile, JSON.stringify({ messages: history }, null, 2));
    fs.renameSync(temporaryFile, MEMORY_FILE);
  } catch (error) {
    console.error("Could not save chat memory:", error.message);
    try { if (fs.existsSync(temporaryFile)) fs.unlinkSync(temporaryFile); } catch {}
  }
}

app.use(express.static(path.join(__dirname, "public")));
app.get("/healthz", (_req, res) => res.json({ ok: true }));

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function broadcast(data, except) {
  for (const client of wss.clients) if (client !== except) send(client, data);
}
function onlineList() {
  return [...clients.entries()].map(([id, user]) => ({ id, username: user.username }));
}
function cleanName(value) {
  return String(value || "Guest").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 20) || "Guest";
}

wss.on("connection", (ws) => {
  const id = Math.random().toString(36).slice(2, 11);
  clients.set(id, { ws, username: "Guest" });
  send(ws, { type: "welcome", id, history });
  broadcast({ type: "users", users: onlineList() });

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const user = clients.get(id);
    if (!user) return;

    if (msg.type === "join") {
      user.username = cleanName(msg.username);
      broadcast({ type: "users", users: onlineList() });
      broadcast({ type: "system", text: user.username + " joined the chat." });
    } else if (msg.type === "chat") {
      const text = String(msg.text || "").trim().slice(0, 1000);
      if (!text) return;
      const item = { type: "chat", id, username: user.username, text, time: Date.now() };
      history.push(item);
      if (history.length > MAX_MESSAGES) history.shift();
      saveHistory();
      broadcast(item);
    } else if (["call-offer", "call-answer", "ice-candidate", "call-decline", "call-end"].includes(msg.type)) {
      const target = clients.get(String(msg.to || ""));
      if (target) send(target.ws, { ...msg, from: id, username: user.username });
    }
  });

  ws.on("close", () => {
    const user = clients.get(id);
    clients.delete(id);
    if (user) broadcast({ type: "system", text: user.username + " left the chat." });
    broadcast({ type: "users", users: onlineList() });
  });
});

server.listen(PORT, "0.0.0.0", () => console.log("Chat listening on " + PORT));
