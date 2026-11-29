import express from "express";
import http from "node:http";
import Docker from "dockerode";
import { WebSocketServer, WebSocket } from "ws";
import crypto from "node:crypto";
import path from "node:path";
import { Writable } from "node:stream";
import tar from "tar-stream";
import { LANGUAGES } from "../../shared/languages.js";

const app = express();
app.use(express.json({ limit: "10mb" }));
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 10 * 1024 * 1024 });
const docker = new Docker({ socketPath: process.env.DOCKER_SOCKET || "/var/run/docker.sock" });
const TOKEN = process.env.RUNNER_TOKEN || "";
const RUNNER_IMAGE = process.env.RUNNER_IMAGE || "online-ide-runner:local";
const timeoutMs = Number(process.env.RUN_TIMEOUT_MS || 10000);
const outputLimit = Number(process.env.MAX_OUTPUT_BYTES || 1048576);
const sessionTtl = Number(process.env.SESSION_TTL_MS || 1800000);
const sessions = new Map();

if (!TOKEN || TOKEN.length < 24) throw new Error("RUNNER_TOKEN must be configured");

// dockerode's demuxStream expects Writable streams, not callback functions.
// Passing callbacks causes "stderr.write is not a function" and crashes the runner.
function writableSink(onChunk = () => {}) {
  return new Writable({
    write(chunk, _encoding, callback) {
      try {
        onChunk(chunk);
        callback();
      } catch (error) {
        callback(error);
      }
    }
  });
}

function demuxContainerStream(container, stream, onStdout, onStderr) {
  container.modem.demuxStream(
    stream,
    writableSink(onStdout),
    writableSink(onStderr)
  );
}
function auth(req, res, next) {
  if (req.headers["x-runner-token"] !== TOKEN) return res.status(401).json({ error: "Unauthorized" });
  next();
}
app.use(auth);
app.get("/health", (_req, res) => res.json({ status: "ok" }));

function safePath(p) {
  return typeof p === "string" && p.length <= 240 && !p.startsWith("/") && !p.includes("\\") &&
    !p.includes("\0") && p.split("/").every(x => x && x !== "." && x !== ".." && /^[\p{L}\p{N}._ -]+$/u.test(x));
}
function createTar(files) {
  const pack = tar.pack();
  const dirs = new Set();
  for (const file of files) {
    if (!safePath(file.path) || typeof file.content !== "string") throw new Error("Invalid project file");
    const parts = file.path.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  for (const dir of [...dirs].sort((a, b) => a.split("/").length - b.split("/").length)) {
    pack.entry({ name: dir + "/", type: "directory", mode: 0o777, uid: 10001, gid: 10001 }, () => {});
  }
  for (const file of files) {
    const content = Buffer.from(file.content, "utf8");
    pack.entry({ name: file.path, size: content.length, mode: 0o644, uid: 10001, gid: 10001 }, content);
  }
  pack.finalize();
  return pack;
}
async function execInContainer(container, cmd) {
  const exec = await container.exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true, Tty: false });
  const stream = await exec.start({ hijack: true, stdin: false });
  demuxContainerStream(container, stream, () => {}, () => {});
  for (;;) {
    const info = await exec.inspect();
    if (!info.Running) {
      if (info.ExitCode !== 0) throw new Error(`Workspace preparation failed (${info.ExitCode})`);
      return;
    }
    await new Promise(r => setTimeout(r, 50));
  }
}
async function getWorkspace(sessionId, files) {
  let session = sessions.get(sessionId);
  if (!session) {
    const volumeName = `ide-${crypto.randomUUID()}`;
    await docker.createVolume({ Name: volumeName, Labels: { app: "online-ide", session: sessionId } });
    session = { volumeName, last: Date.now() };
    sessions.set(sessionId, session);
  }
  session.last = Date.now();

  // Use a Docker named volume rather than a runner-container path. This works with
  // Docker Desktop on Windows/macOS as well as Linux; the daemon mounts the same volume.
  const helper = await docker.createContainer({
    Image: RUNNER_IMAGE, User: "0:0", Cmd: ["sh", "-lc", "sleep 60"],
    HostConfig: { Mounts: [{ Type: "volume", Source: session.volumeName, Target: "/workspace" }], NetworkMode: "none" }
  });
  try {
    await helper.start();
    await execInContainer(helper, ["sh", "-lc", "find /workspace -mindepth 1 -maxdepth 1 ! -name node_modules ! -name .pylibs ! -name .npm -exec rm -rf -- {} +; mkdir -p /workspace/.build/tmp; chmod -R a+rwX /workspace"]);
    await helper.putArchive(createTar(files), { path: "/workspace" });
  } finally {
    try { await helper.kill(); } catch {}
    try { await helper.remove({ force: true }); } catch {}
  }
  return session.volumeName;
}
function commandFor(language, entryFile, args) {
  const cfg = LANGUAGES[language];
  if (!cfg) throw new Error("Unsupported language");
  const run = [...cfg.run];
  if (["python", "javascript", "php", "ruby"].includes(language)) run.push(entryFile);
  else if (language === "java") run.push(path.basename(entryFile).replace(/\.java$/i, ""));
  else if (language === "typescript") run.push(`/workspace/.build/tsout/${entryFile.replace(/\.ts$/i, ".js")}`);
  return { compile: cfg.compile, run: [...run, ...args] };
}
async function removeContainer(container) {
  if (!container) return;
  try { await container.kill(); } catch {}
  try { await container.remove({ force: true, v: true }); } catch {}
}
async function execute(payload, send, sessionId, controls = {}) {
  const language = payload.language;
  if (!LANGUAGES[language]) throw new Error("Unsupported language");
  const files = payload.files || [{ path: payload.entryFile || `main.${LANGUAGES[language].extension}`, content: payload.code || "" }];
  const entryFile = payload.entryFile || files[0]?.path;
  if (!entryFile || !files.some(f => f.path === entryFile)) throw new Error("Entry file not found");
  const volumeName = await getWorkspace(sessionId, files);
  const { compile, run } = commandFor(language, entryFile, payload.args || []);
  const started = Date.now();
  let total = 0;
  let finished = false;
  let container;
  const output = (streamName, chunk) => {
    if (finished) return;
    total += chunk.length;
    if (total > outputLimit) {
      finished = true;
      send({ type: "error", message: "Output limit exceeded" });
      removeContainer(container);
      return;
    }
    send({ type: "out", stream: streamName, data: chunk.toString("utf8") });
  };
  const waitExec = async (exec, stream) => {
    demuxContainerStream(container, stream, b => output("out", b), b => output("err", b));
    while (!finished) {
      const info = await exec.inspect();
      if (!info.Running) return info.ExitCode;
      await new Promise(r => setTimeout(r, 80));
    }
    return null;
  };
  try {
    container = await docker.createContainer({
      Image: LANGUAGES[language].image, WorkingDir: "/workspace", User: "10001:10001",
      Cmd: ["/bin/sh", "-lc", "sleep 3600"],
      Env: ["HOME=/tmp", "TMPDIR=/workspace/.build/tmp", "GOTMPDIR=/workspace/.build/tmp", "PYTHONPATH=/workspace/.pylibs", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"],
      HostConfig: {
        Mounts: [{ Type: "volume", Source: volumeName, Target: "/workspace" }],
        NetworkMode: "none", ReadonlyRootfs: true, Memory: 536870912, MemorySwap: 536870912,
        NanoCpus: 2000000000, PidsLimit: 64, CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges:true"],
        Tmpfs: { "/tmp": "rw,noexec,nosuid,size=64m,mode=1777" }
      },
      AttachStdin: true, AttachStdout: true, AttachStderr: true, OpenStdin: true, Tty: false
    });
    await container.start();
    controls.container = container;
    const timer = setTimeout(async () => {
      if (finished) return;
      finished = true;
      send({ type: "error", message: "Execution timed out" });
      await removeContainer(container);
    }, timeoutMs);
    let exitCode = 0;
    if (compile) {
      const compileEnv = ["HOME=/tmp", "TMPDIR=/workspace/.build/tmp", "GOTMPDIR=/workspace/.build/tmp", "PYTHONPATH=/workspace/.pylibs", `ENTRY_FILE=${entryFile}`];
      const compileExec = await container.exec({ Cmd: compile, AttachStdout: true, AttachStderr: true, Tty: false, WorkingDir: "/workspace", Env: compileEnv });
      const compileStream = await compileExec.start({ hijack: true, stdin: false });
      exitCode = await waitExec(compileExec, compileStream);
      if (exitCode !== 0 || finished) {
        clearTimeout(timer);
        if (!finished) { finished = true; send({ type: "exit", exitCode, timeMs: Date.now() - started }); }
        return;
      }
    }
    const runExec = await container.exec({
      Cmd: run, AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: false,
      WorkingDir: "/workspace", Env: ["HOME=/tmp", "PYTHONPATH=/workspace/.pylibs", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"]
    });
    const runStream = await runExec.start({ hijack: true, stdin: true });
    controls.stream = runStream;

    // Flush input typed while the workspace was being prepared or the project compiled.
    const queuedInput = Array.isArray(controls.pendingStdin) ? controls.pendingStdin.splice(0) : [];
    if (payload.stdin) queuedInput.unshift(String(payload.stdin).replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
    for (const chunk of queuedInput) {
      if (runStream.writable) runStream.write(chunk);
    }

    exitCode = await waitExec(runExec, runStream);
    clearTimeout(timer);
    if (!finished) { finished = true; send({ type: "exit", exitCode, timeMs: Date.now() - started }); }
  } finally {
    controls.container = null;
    controls.stream = null;
    if (Array.isArray(controls.pendingStdin)) controls.pendingStdin.length = 0;
    await removeContainer(container);
  }
}
async function quickRun(body) {
  const started = Date.now();
  const chunks = { stdout: "", stderr: "" };
  let exitCode = null, timedOut = false, finalMessage = null;
  await execute(body, msg => {
    if (msg.type === "out") chunks[msg.stream === "err" ? "stderr" : "stdout"] += msg.data;
    else if (msg.type === "exit") { exitCode = msg.exitCode; finalMessage = msg; }
    else if (msg.type === "error") { timedOut = /timed out/.test(msg.message); chunks.stderr += msg.message; }
  }, `quick-${crypto.randomUUID()}`);
  return { ...chunks, exitCode, timeMs: finalMessage?.timeMs ?? Date.now() - started, timedOut };
}
app.post("/run", async (req, res) => {
  try { res.json(await quickRun(req.body)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
server.on("upgrade", (req, socket, head) => {
  if (req.url !== "/ws" || req.headers["x-runner-token"] !== TOKEN) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, req));
});
wss.on("connection", ws => {
  const sessionId = crypto.randomUUID();
  const controls = { container: null, stream: null, pendingStdin: [] };
  let running = false;
  ws.on("message", async raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return ws.send(JSON.stringify({ type: "error", message: "Invalid JSON" })); }
    try {
      if (msg.type === "run") {
        if (running) return ws.send(JSON.stringify({ type: "error", message: "A run is already active" }));
        running = true;
        controls.pendingStdin.length = 0;
        await execute(msg, out => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(out)); }, sessionId, controls)
          .catch(e => ws.send(JSON.stringify({ type: "error", message: e.message })))
          .finally(() => { running = false; });
      } else if (msg.type === "stdin") {
        // xterm emits CR for Enter; Docker exec has TTY disabled, so send LF to stdin.
        const input = String(msg.data || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        if (controls.stream?.writable) controls.stream.write(input);
        else if (running && input) controls.pendingStdin.push(input);
      } else if (msg.type === "kill") {
        controls.pendingStdin.length = 0;
        if (controls.container) await removeContainer(controls.container);
        ws.send(JSON.stringify({ type: "exit", exitCode: 137, timeMs: 0 }));
      } else if (msg.type === "resize") {
        // xterm sends terminal dimensions. TTY is deliberately disabled for safe stream demux.
      } else if (msg.type === "install") {
        if (!sessions.has(sessionId)) await getWorkspace(sessionId, [{ path: "main.txt", content: "" }]);
        if (!["pip", "npm"].includes(msg.manager) || !Array.isArray(msg.packages)) throw new Error("Invalid package install request");
        const packages = msg.packages.map(String);
        if (!packages.length || packages.length > 20 || packages.some(p => !/^[a-zA-Z0-9@._/-]+$/.test(p) || p.startsWith("-"))) throw new Error("Invalid package name");
        const session = sessions.get(sessionId);
        const image = msg.manager === "pip" ? "online-ide-python:local" : "online-ide-node:local";
        const command = msg.manager === "pip"
          ? ["python3", "-m", "pip", "install", "--disable-pip-version-check", "--target", "/workspace/.pylibs", ...packages]
          : ["npm", "install", "--prefix", "/workspace", "--no-audit", "--no-fund", ...packages];
        const c = await docker.createContainer({
          Image: image, WorkingDir: "/workspace", User: "10001:10001", Cmd: command,
          HostConfig: { Mounts: [{ Type: "volume", Source: session.volumeName, Target: "/workspace" }], NetworkMode: "bridge",
            ReadonlyRootfs: true, Memory: 536870912, MemorySwap: 536870912, NanoCpus: 1000000000, PidsLimit: 64,
            CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Tmpfs: { "/tmp": "rw,nosuid,size=128m,mode=1777" } },
          AttachStdout: true, AttachStderr: true
        });
        const stream = await c.attach({ stream: true, stdout: true, stderr: true });
        demuxContainerStream(c, stream,
          b => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "out", stream: "out", data: b.toString() })); },
          b => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "out", stream: "err", data: b.toString() })); });
        await c.start();
        const result = await c.wait();
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "exit", exitCode: result.StatusCode, timeMs: 0 }));
        await c.remove({ force: true });
      } else {
        throw new Error("Unsupported message type");
      }
    } catch (e) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "error", message: e.message })); }
  });
  ws.on("close", async () => { if (controls.container) await removeContainer(controls.container); });
});
setInterval(async () => {
  const now = Date.now();
  for (const [id, session] of sessions) if (now - session.last > sessionTtl) {
    sessions.delete(id);
    try { await docker.getVolume(session.volumeName).remove(); } catch {}
  }
}, 60000).unref();
server.listen(8090, "0.0.0.0", () => console.log("Private runner listening on 8090"));
