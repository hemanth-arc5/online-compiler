# Codie — Online IDE (Phase 1 + Phase 2)

A local, Docker-backed online IDE with a React/Vite interface, Monaco editor, xterm.js terminal, a file explorer, multi-file projects, live output, stdin, arguments, package installation, and a sandboxed browser preview for HTML/CSS/JavaScript.

> This is a local development project. The Runner has Docker Engine socket access, which is effectively host-level privilege. Do not expose this stack or its Runner directly to the public internet. See the security section before any deployment.

## Architecture

```text
Browser (http://localhost:5173)
  React + Vite build + Monaco + xterm.js + project/file manager
       | same-origin HTTP + WebSocket (/run, /api, /ws)
       v
Frontend Nginx (port 5173)
       | reverse proxy
       v
Express API (private Docker network; published locally on 8080)
  validation, origin checks, rate limits, request-size limits
       | private HTTP + WebSocket
       v
Runner (private Docker network; not published)
  per-WebSocket session workspace stored in a Docker named volume
       | Docker Engine API
       v
Fresh language container for each run
  C, C++, Python, Java, Node.js, TypeScript, Go, Rust, PHP, Ruby
  no network, read-only root, resource limits, non-root language user
```

## Features included in Phase 2

- Monaco editor with syntax highlighting, completion support, bracket matching, tabs, and Ctrl+Enter to run.
- File explorer: create files/folders, rename, delete, open multiple tabs, and nested paths.
- Language detection from the active file extension with a manual language override.
- Server execution for C, C++, Python, Java, JavaScript/Node.js, TypeScript, Go, Rust, PHP, and Ruby.
- WebSocket terminal output, interactive stdin, Stop, and command-line arguments passed as argv values.
- Resizable terminal docked at the bottom or right; size is remembered in localStorage.
- Upload source files, upload a ZIP project, upload a directory, download the active file, and export the project as ZIP.
- `pip` and `npm` package installation in the current WebSocket session workspace.
- HTML/CSS/browser JavaScript preview in a sandboxed iframe (`sandbox="allow-scripts"`, without same-origin permission) with a restrictive preview CSP.
- Browser-local autosave of project files using localStorage.

Phase 3 will add the four coordinated visual themes: Clean Light, Dark, Neon Noir, and Alien Green.

## Requirements

- Docker Desktop / Docker Engine running.
- Docker Compose v2 (`docker compose` command).
- For optional Vite development mode: Node.js 22 or newer and npm.

## Run with Docker on Windows PowerShell

Open PowerShell in this project folder.

### 1. Create `.env`

```powershell
Copy-Item .env.example .env
```

Generate a unique local token and replace `RUNNER_TOKEN` in `.env`:

```powershell
$token = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$content = Get-Content .env
$content = $content | ForEach-Object {
  if ($_ -match '^RUNNER_TOKEN=') { "RUNNER_TOKEN=$token" } else { $_ }
}
Set-Content .env $content -Encoding ASCII
```

Do not commit `.env` or share its token. The reviewed source ZIP intentionally does not contain `.env`. If you previously shared an archive containing `.env`, rotate `RUNNER_TOKEN` before continuing.

### 2. Build the language images

Do this once, or whenever a language Dockerfile changes:

```powershell
docker compose --profile images build
```

### 3. Build API, Runner, and frontend

```powershell
docker compose build api runner frontend
```

### 4. Start all application services

```powershell
docker compose up -d api runner frontend
```

Open the IDE:

**http://localhost:5173**

API health check:

**http://localhost:8080/health**

Check service status:

```powershell
docker compose ps
```

Follow logs:

```powershell
docker compose logs -f api runner frontend
```

Stop services:

```powershell
docker compose down
```

Do not use `docker compose down -v` unless you intentionally want to delete Docker volumes.

## Optional frontend development mode

You can run Vite outside Docker while API and Runner stay in Docker.

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. The Vite dev server proxies `/api`, `/health`, `/run`, and `/ws` to `http://localhost:8080`. Ensure `.env` includes `http://localhost:5173` in `ALLOWED_ORIGINS`.

## First run test

1. Open `http://localhost:5173`.
2. `main.py` is loaded by default.
3. Press **Run** or **Ctrl+Enter**.
4. Type a name into the terminal and press Enter. The Python sample reads stdin and prints a greeting.
5. Switch the active file to a `.cpp` file or create one and select C++ in the language menu to test compiled code.

Quick API check from PowerShell:

```powershell
$body = @{ language = 'python'; code = 'print("Hello from Codie")' } | ConvertTo-Json
Invoke-RestMethod -Uri 'http://localhost:8080/run' -Method POST -ContentType 'application/json' -Body $body
```

## Project limits

The API and Runner defaults are controlled by `.env.example`: 20 files, 2 MiB per file, 10 MiB total project data, 10-second execution timeout, 1 MiB output cap, 512 MiB execution memory, 2 CPU cores, and 64 processes per run. Review and tune limits before use with real users.

The browser project model stores text files. Binary assets are not supported in the code editor upload pipeline. The HTML preview supports local CSS/JS files embedded into the preview document; external network access is blocked by the preview CSP.

The interactive session workspace and installed packages are retained for that WebSocket session and expire after the configured idle TTL. Refreshing the browser creates a new execution session.

## Security checklist

- Keep the Runner on a private network. It has Docker socket access and therefore can control the Docker host.
- Do not publish port 8090, mount `docker.sock` into the API, or expose the Runner to browsers.
- Use a dedicated worker host or VM for the Runner; do not colocate it with valuable services.
- Use TLS/WSS behind a reverse proxy in any shared environment.
- Set a long random `RUNNER_TOKEN`, exact `ALLOWED_ORIGINS`, rate limits, and request/upload limits.
- Execution containers use no network, a read-only root filesystem, tmpfs `/tmp`, non-root UID, dropped capabilities, no-new-privileges, memory/CPU/PID limits, an execution timeout, and an output cap.
- Package installation is separate from code execution and enables outbound network in the install container. The local Compose sample does not restrict registry egress. In production use an egress proxy/firewall allowlisting only approved package registries.
- Docker containers alone are not a complete hostile-code boundary. Use gVisor or Firecracker/microVMs, a job queue, isolated worker machines, quotas, authentication, audit logging, and abuse monitoring before accepting untrusted public workloads.
- Apply host, Docker Engine, kernel, base-image, and dependency security updates regularly.

## Troubleshooting

**IDE page does not load:** check `docker compose ps` and `docker compose logs --tail 100 frontend`.

**WebSocket shows reconnecting:** check that `ALLOWED_ORIGINS` includes `http://localhost:5173`, then restart API and frontend:

```powershell
docker compose up -d --force-recreate api frontend
```

**Runner cannot access Docker:** verify Docker Desktop is running and `docker compose logs --tail 100 runner`.

**Language image not found:** rebuild language images with `docker compose --profile images build`.

**Port is already in use:** change the host-side port mapping in `docker-compose.yml`, and adjust the URL you open in the browser. If changing the host port, also update `ALLOWED_ORIGINS` with the browser origin.

## Execution latency optimization (Phase 2.1)
The runner keeps one network-isolated workspace helper container per WebSocket session and hashes the submitted project files. When the project is unchanged, repeated Run requests skip workspace cleanup and archive upload. Every actual program run still uses a fresh language execution container. Package folders (`node_modules`, `.pylibs`, `.npm`) persist in the session volume. Quick HTTP `/run` calls create an ephemeral session and clean it up after completion.

The first run in a new browser session still has a cold-start cost because Docker creates a named volume, starts the workspace helper, and creates an isolated execution container. Subsequent runs with unchanged files avoid the helper startup and workspace re-upload. This is an optimization, not a fixed latency guarantee; image startup, compilation, and host performance still affect run time.
