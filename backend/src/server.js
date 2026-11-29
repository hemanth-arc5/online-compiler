import express from "express";
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { LANGUAGES } from "../../shared/languages.js";

const env = process.env;
const PORT = Number(env.PORT || 8080);
const RUNNER = env.RUNNER_URL || "http://runner:8090";
const TOKEN = env.RUNNER_TOKEN || "";
const origins = new Set((env.ALLOWED_ORIGINS || "http://localhost:5173,http://localhost:8080").split(",").map(x => x.trim()));
const maxFiles = Number(env.MAX_FILES || 20);
const maxFileBytes = Number(env.MAX_FILE_BYTES || 2 * 1024 * 1024);
const maxTotalBytes = Number(env.MAX_TOTAL_BYTES || 10 * 1024 * 1024);

if (!TOKEN || TOKEN.length < 24) throw new Error("RUNNER_TOKEN must be configured and at least 24 characters");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: Number(env.MAX_REQUEST_BYTES || 10 * 1024 * 1024) }));
app.use(rateLimit({
  windowMs: Number(env.RATE_LIMIT_WINDOW_MS || 60000),
  limit: Number(env.RATE_LIMIT_MAX || 30),
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

function validPath(p) {
  if (typeof p !== "string" || !p || p.length > 240 || p.includes("\\") || p.startsWith("/") || p.includes("\0")) return false;
  const parts = p.split("/");
  return parts.every(part => part && part !== "." && part !== ".." && /^[\p{L}\p{N}._ -]+$/u.test(part));
}
function normalizeFiles(body) {
  const files = Array.isArray(body.files) ? body.files : [{ path: body.entryFile || `main.${LANGUAGES[body.language]?.extension || "txt"}`, content: body.code ?? "" }];
  if (!files.length || files.length > maxFiles) throw new Error(`Project must contain 1-${maxFiles} files`);
  let total = 0;
  const seen = new Set();
  const clean = files.map(f => {
    if (!validPath(f.path) || seen.has(f.path)) throw new Error("Invalid or duplicate file path");
    if (typeof f.content !== "string") throw new Error("File content must be text");
    const size = Buffer.byteLength(f.content, "utf8");
    if (size > maxFileBytes) throw new Error(`File exceeds ${maxFileBytes} bytes`);
    total += size;
    seen.add(f.path);
    return { path: f.path, content: f.content };
  });
  if (total > maxTotalBytes) throw new Error(`Project exceeds ${maxTotalBytes} bytes`);
  const entryFile = body.entryFile || clean[0].path;
  if (!seen.has(entryFile)) throw new Error("entryFile must refer to an uploaded project file");
  return { files: clean, entryFile };
}
const runSchema = z.object({
  language: z.string().refine(v => Object.hasOwn(LANGUAGES, v), "Unsupported language"),
  code: z.string().optional(),
  files: z.array(z.object({ path: z.string(), content: z.string() })).optional(),
  entryFile: z.string().optional(),
  args: z.array(z.string().max(500)).max(40).optional(),
  stdin: z.string().max(100000).optional()
});

app.get("/health", (_req, res) => res.json({ status: "ok", languages: Object.keys(LANGUAGES) }));
app.get("/api/languages", (_req, res) => res.json(Object.entries(LANGUAGES).map(([id, x]) => ({ id, extension: x.extension }))));

app.post("/run", async (req, res) => {
  const parsed = runSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid request" });
  try {
    const project = normalizeFiles(parsed.data);
    const response = await fetch(`${RUNNER}/run`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-runner-token": TOKEN },
      body: JSON.stringify({ ...parsed.data, ...project })
    });
    const data = await response.json().catch(() => ({ error: "Invalid runner response" }));
    res.status(response.status).json(data);
  } catch (e) {
    console.error("Runner request failed:", e.message);
    res.status(502).json({ error: "Execution runner unavailable" });
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: Number(env.MAX_REQUEST_BYTES || 10 * 1024 * 1024) });

server.on("upgrade", (req, socket, head) => {
  const origin = req.headers.origin;
  if (!origin || !origins.has(origin)) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  if (req.url !== "/ws") {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, req));
});

wss.on("connection", (client, req) => {
  const upstreamUrl = RUNNER.replace(/^http/, "ws") + "/ws";
  const upstream = new WebSocket(upstreamUrl, { headers: { "x-runner-token": TOKEN } });
  const queue = [];
  client.on("message", raw => {
    if (raw.length > Number(env.MAX_REQUEST_BYTES || 10 * 1024 * 1024)) return client.close(1009, "Message too large");
    try {
      const msg = JSON.parse(raw.toString());
      if (!["run", "install", "stdin", "resize", "kill"].includes(msg.type)) throw new Error("Unsupported message type");
      if (msg.type === "run") {
        if (!Object.hasOwn(LANGUAGES, msg.language)) throw new Error("Unsupported language");
        const project = normalizeFiles(msg);
        msg.files = project.files;
        msg.entryFile = project.entryFile;
        msg.args = Array.isArray(msg.args) ? msg.args.slice(0, 40).map(String) : [];
      }
      if (msg.type === "install" && (!["pip", "npm"].includes(msg.manager) || !Array.isArray(msg.packages) || !msg.packages.length || msg.packages.length > 20)) throw new Error("Invalid install request");
      const data = JSON.stringify(msg);
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data);
      else queue.push(data);
    } catch (e) {
      client.send(JSON.stringify({ type: "error", message: e.message }));
    }
  });
  upstream.on("open", () => queue.splice(0).forEach(x => upstream.send(x)));
  upstream.on("message", (data, isBinary) => {

    if (client.readyState !== WebSocket.OPEN) {
        return;
    }

    client.send(data, {
        binary: isBinary
    });

});
  upstream.on("close", () => { if (client.readyState === WebSocket.OPEN) client.close(); });
  upstream.on("error", () => { if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: "error", message: "Execution runner unavailable" })); });
  client.on("close", () => { if (upstream.readyState === WebSocket.OPEN) upstream.close(); });
});

server.listen(PORT, "0.0.0.0", () => console.log(`API listening on ${PORT}`));
