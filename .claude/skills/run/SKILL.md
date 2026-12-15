---
name: run
description: Bring up the full local stack (Aztec sandbox, contracts, backend services) and the web wallet dev server from a clean checkout, for a browser on the same machine or behind a public preview URL such as a Capy published port, and drive wallet flows on it. Use when asked to run, start, open or preview the web wallet, to see a change working in the real app, to run a feature or e2e spec against the sandbox, to test a migration, Savings or a mainnet fork locally, or to debug the sandbox. For screenshots that the demo fixtures can show, use the pr-screenshots skill.
---

# Run the local stack and web wallet

Run every command from the repository root. `pnpm sandbox:up --wallet` starts only what is not running, so rerun it whenever something is down.

## 0. Where the browser is

- **A Capy cloud machine.** You have Capy's `tools.expose.port`, and `$CAPY_MACHINE_CONFIG` is set on the machine. The person opens the wallet in their own browser: the machine's Chrome has no platform authenticator, so passkey creation there fails with `NotAllowedError`. Do §1, then [Remote preview on Capy](#remote-preview-on-capy).
- **Behind another tunnel or proxy** (ngrok, Codespaces, Tailscale Serve, a reverse proxy). Do §1, then [Serve the wallet at a public URL](public-url.md).
- **A browser on this machine**, such as on a laptop. Do §1 and open http://localhost:5173, not the `127.0.0.1` address the dev server's log prints: the passkey RP is `localhost`. Change nothing else.

## 1. Bootstrap, then bring up the stack and the wallet

Start this as a background task and wait for it to finish: in Claude Code, `run_in_background: true` with `timeout: 7200000`; on Capy, `execution: "background"` with `timeout: 7200`, then `wait` on its operation. Do not poll it with `pgrep` or `ps`. Each long-lived service starts in a session of its own, so the stack keeps running after the task exits.

```bash
mkdir -p .context/logs
{ time pnpm bootstrap build:web-deps && time pnpm sandbox:up --wallet ; } > .context/logs/bootstrap.log 2>&1
```

It ends with `Stack and web wallet are up: http://localhost:5173`. If it exits non-zero, read the end of `.context/logs/bootstrap.log`. A `sandbox:up` failure names its own log under `/tmp/webwallet-sandbox-logs/`, and the dev server logs to `/tmp/webwallet-sandbox-logs/web-wallet.log`. `curl -sf http://localhost:5173/` tells you whether the dev server answers.

## Remote preview on Capy

1. Call `tools.port.list` and check that 5173 is listening. Then publish it:
   ```js
   await tools.expose.port({
     port: 5173,
     title: "zk.money wallet (sandbox)",
     cwd: "/workspace/obsidion-wallet",
     command: "pnpm sandbox:up --wallet >> /tmp/webwallet-relaunch.log 2>&1",
   })
   ```
   Set `cwd` to the repository root. When someone opens the preview after the machine slept, Capy reruns `command` if nothing listens on 5173. It does not when you wake the machine yourself, so then run `pnpm sandbox:up --wallet`. Sleep kills every process, so the command has to bring the whole stack back, and it must leave a running stack alone. `sandbox:up --wallet` does both. The dev server starts last, so opening the preview again during the two minutes the stack takes can start the command again: that run waits for the first, then changes nothing. Never use a command that tears down or wipes the stack. The result's `preview_url` (`https://5173-<random>.capysandbox.net`) lasts 24 hours. Publishing the port again keeps the same URL.
2. Give the dev server its public origin, replacing `<preview_url>`. The server restarts by itself, and `web-wallet.log` then shows `server restarted.`:
   ```bash
   URL=<preview_url>
   touch packages/web-wallet/.env.local
   sed -i '/^SANDBOX_PUBLIC_ORIGIN=/d' packages/web-wallet/.env.local
   echo "SANDBOX_PUBLIC_ORIGIN=$URL" >> packages/web-wallet/.env.local
   ```
   From then on the dev server accepts the preview host, sends the browser's sandbox requests through its own `/svc/*` paths, and makes the preview host the passkey RP ([public URL](public-url.md)). Before this step the preview still loads, because Capy's forwarder sends `Host: localhost:5173`, but every sandbox request goes to the viewer's own `localhost`. The relaunch command reads the file too. If the restart fails with `conflicts with local: expected localhost`, passkey-web's build predates this checkout: run `pnpm build:passkey-web`, then `kill -- -$(cat /tmp/webwallet-sandbox-logs/web-wallet.pid)` and `pnpm sandbox:up --wallet`.
3. Check the preview. Open the URL with the browser tool. The console must show no errors, and **Create Account** must reach the **Save your account** screen. A network log with no `localhost` request does not prove the page sends none: this browser runs on the same machine, so a leaked request still succeeds, and the log can miss requests made during boot. For proof, drive a browser whose loopback traffic fails, such as Chromium through a proxy that refuses loopback hosts, started with `--proxy-bypass-list=<-loopback>` so `localhost` goes through the proxy too.
4. Give the person the URL. They create the passkey in their own browser. Tell them to keep the URL to themselves: it serves this checkout's source and the sandbox's unlocked anvil accounts to anyone who has it.
5. Keep the machine awake while they use it. Each request to the preview keeps it awake 5 more minutes, for up to 4 hours after the thread was last used. If the machine sleeps, the relaunch starts a fresh chain, so the person's sandbox account is gone. To keep the machine awake longer, end your turn with this background command (`timeout: 21600`, the 6-hour maximum) and `wait` on its operation. It also wakes you if the wallet stops answering:
   ```bash
   while curl -sf -m 10 -o /dev/null http://localhost:5173/; do sleep 60; done
   ```

## Reference

Read the file for the task in front of you:

- [stack.md](stack.md): prerequisites, ports, health checks, rebuilds after a branch switch, teardown, and how the Oxide stack and the Obsidion contracts deploy.
- [wallet-flows.md](wallet-flows.md): onboarding and funding a sandbox account, worked examples, and the web-wallet e2e suite.
- [migration.md](migration.md): portal rolls, frozen-portal and two-rollup migrations, and a v5 source.
- [holdings.md](holdings.md): Sky savings, vault holdings, the holdings CLI and a mainnet fork.
- [public-url.md](public-url.md): the dev server behind a tunnel or proxy other than Capy.
- [troubleshooting.md](troubleshooting.md): a symptom, its cause and its fix.

## Stop

```bash
pnpm sandbox:down
```

This also stops the dev server that `--wallet` started. To serve on localhost again, delete the `SANDBOX_PUBLIC_ORIGIN` line from `packages/web-wallet/.env.local`.
