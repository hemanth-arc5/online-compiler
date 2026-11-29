# Codie Phase 2 — Source Review

Reviewed from the uploaded `codedock-online-ide-phase2-fast` archive.

## Fixes applied in this reviewed copy

1. **Removed the bundled `.env` file.** The submitted archive contained a configured `RUNNER_TOKEN`. Treat that token as exposed and generate a new local token in your own `.env` file. `.env.example` remains in the archive.
2. **Actual workspace reuse.** The submitted Runner created and destroyed a workspace-helper container on every run and re-uploaded every file. The reviewed Runner keeps one isolated helper per WebSocket session and hashes file paths/content; it re-uploads only when project content changes. The user program still runs in a fresh language container per run.
3. **Workspace permission correction.** The submitted helper dropped all Linux capabilities and then ran `chmod -R` over files owned by UID 10001. Without `CAP_FOWNER`, that recursive chmod can fail on files not owned by root. The helper still runs with a read-only root and no network, but retains the capabilities needed for workspace maintenance; it does not receive the Docker socket.
4. **Interactive input buffering.** Keystrokes sent while the workspace/execution container is starting are buffered and forwarded once the program stdin stream is attached. Input is ignored when no run is active.
5. **Stop handling.** Cancellation is checked during workspace/container startup and execution polling to reduce races and duplicate exit/error messages.
6. **Java package launch.** The Runner now derives a simple package-qualified main class from the selected `.java` file's `package` declaration.
7. **Go module subdirectory entry.** For module-based projects, compilation targets the directory containing the selected entry file.
8. **Browser folder persistence.** Explicit directories are saved in localStorage along with project files.
9. **API cleanup.** Removed an unused `http-proxy` import/object and changed upstream connection failures on `/run` to HTTP 502 rather than HTTP 400.
10. **Documentation corrected.** Performance documentation now describes the implemented session helper/hash cache instead of claiming behavior absent from the submitted source.

## Checks performed

- `node --check` passed for backend, Runner, and shared language configuration.
- JSX transpilation/parsing passed for `frontend/src/App.jsx` and `frontend/src/main.jsx` using the installed TypeScript transpiler.
- Docker Compose YAML and all package JSON files parsed successfully.
- Shell syntax checks passed for the configured C, C++, Java, TypeScript, Go, and Rust compile commands.

A full `npm install`, Vite production build, Docker image build, and end-to-end run could not be completed in the review environment because npm package installation timed out and Docker Engine was unavailable. Please run the verification steps in the README on your computer.

## Remaining limitations / production work

- The Runner runs as root because it controls the local Docker socket. Docker socket access is effectively host-level privilege. Keep it private and on a dedicated worker host; do not expose it publicly.
- The API has no user authentication. The Express HTTP rate limiter does not rate-limit WebSocket upgrades per client IP. Add authentication and WebSocket connection/message rate limits before multi-user deployment.
- Package installation containers use Docker's bridge network, so outbound access is not restricted to only PyPI/npm in this local Compose configuration. Add an egress proxy/firewall allowlist for production.
- Execution containers use Docker's default seccomp profile; this project does not ship a custom seccomp JSON profile.
- If the Runner process or Docker host is terminated ungracefully, named session volumes/helper containers can remain until an explicit stale-resource cleanup task is added.
- The editor handles text files. Binary assets are not supported by the source-upload API.
- Java package detection is intentionally basic (a standard `package a.b;` declaration in the selected entry source). Complex Java module/build systems need dedicated project configuration.
- Go dependency downloads are unavailable during normal execution because execution containers have no network. Dependencies must already be present in the image/cache or supplied by a controlled prefetch/install workflow.
- npm dependency versions are declared in package manifests but lockfiles are not included. Generate and commit lockfiles for reproducible builds.

## Local setup reminder

Create `.env` from `.env.example`, generate a fresh random `RUNNER_TOKEN`, then build language images and start the services. Never add `.env` to ZIP archives or source control.
