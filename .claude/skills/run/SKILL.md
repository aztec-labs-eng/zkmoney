---
name: run
description: Bring up the full local stack (Aztec sandbox, contracts, backend services) and the web wallet dev server from a clean checkout. Use when asked to run, start, or open the web wallet locally, or to see a change working in the real app. For screenshots that the demo fixtures can show, use the pr-screenshots skill.
---

# Run the local stack and web wallet

Run every command from the repository root.

## 1. Bootstrap and bring up the stack

Start this as a background Bash task (`run_in_background: true`, `timeout: 7200000`) and wait for its completion notice. Do not poll it with `pgrep` or `ps`.

```bash
mkdir -p .context/logs
{ time pnpm bootstrap build:web-deps sandbox:up ; } > .context/logs/bootstrap.log 2>&1
```

If it exits non-zero, read the end of `.context/logs/bootstrap.log`. A `sandbox:up` failure names its own log under `/tmp/webwallet-sandbox-logs/`.

## 2. Start the wallet

Take the `cd packages/web-wallet` and `pnpm dev` lines printed after `Stack is up. Next:` from the log, not retyped (they carry the stack's ports), and run them detached:

```bash
START=$(sed -n '/^Stack is up\. Next:$/,/ pnpm dev/p' .context/logs/bootstrap.log | tail -n +2)
printf '%s\n' "$START"
setsid nohup bash -c "$START" > .context/logs/web-wallet.log 2>&1 < /dev/null &
echo $! > .context/logs/web-wallet.pid
```

Wait for Vite with a background Bash task. It ends on the `Local:` line, which holds the app URL, or prints the log tail if the dev server dies:

```bash
until grep 'Local:' .context/logs/web-wallet.log; do
  kill -0 "$(cat .context/logs/web-wallet.pid)" 2>/dev/null || { tail -30 .context/logs/web-wallet.log; exit 1; }
  sleep 1
done
```

## Passkeys in a headless browser

A headless Chromium on Linux has no passkey to offer. Open the wallet with `?virtualPasskey` and press `virtual-passkey-continue` on each passkey sheet; see [Virtual passkey](../../../packages/web-wallet/README.md#virtual-passkey).

## Stop

```bash
kill -- -"$(cat .context/logs/web-wallet.pid)"
pnpm sandbox:down
```
