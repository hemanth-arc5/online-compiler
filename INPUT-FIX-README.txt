Codie Phase 2 — Interactive stdin patch

This patch fixes line-based terminal input for non-TTY Docker exec streams.
It changes only:
  frontend/src/App.jsx
  runner/src/server.js

What changed:
- xterm Enter (CR) is normalized to LF before sending to the container.
- Terminal input is locally echoed and supports Backspace for line editing.
- Input is sent to the program when Enter is pressed, which supports Python input(), C/C++ scanf/fgets, and similar line-based reads.
- Runner queues stdin sent while the workspace is being prepared or a compile step is running, then flushes it when the executable starts.
- Ctrl+C sends the existing kill message.

Apply:
1. Stop the stack from the project root: docker compose down
2. Extract this ZIP into the project root (the folder containing docker-compose.yml), allowing overwrite.
3. Rebuild: docker compose build --no-cache api runner frontend
4. Start: docker compose up -d api runner frontend
5. Open http://localhost:5173 and hard-refresh (Ctrl+F5).

Test in Codie:
name = input("Enter your name: ")
print("Welcome", name)

Click Run, click inside the terminal, type a name and press Enter.

Note: this input handling is line-buffered because the execution stream uses TTY=false
so stdout and stderr can remain separate. It supports ordinary line-oriented stdin,
not full-screen terminal applications that require raw TTY mode (vim, top, etc.).
