# web-wallet-desktop — run the web wallet locally

An Electron launcher that lets a user run the zk.money web wallet entirely on their own machine,
with the passkeys they registered on the hosted wallet still working.

This README is for developers building and releasing the app. For the other audiences:

- [USER-GUIDE.md](./USER-GUIDE.md) — end-user guide: what the app does, caveats, troubleshooting.
- [HOW-IT-WORKS.md](./HOW-IT-WORKS.md) — detailed explanation of the origin trick, written for users
  who want to understand what the app does to their machine.

## How it works

Electron here is a packager and process manager only — there is no BrowserWindow. On launch the app:

1. Generates a per-install self-signed TLS certificate for the configured hostname (in-process via
   `selfsigned`, stored under the app's user-data dir) and computes its SPKI SHA-256 fingerprint.
2. Serves the bundled wallet build (`web/`) from an HTTPS server bound to `127.0.0.1` on a random
   port, with the same headers/rewrites the Vercel deployment applies: COOP+COEP on every response
   (`crossOriginIsolated` → SharedArrayBuffer → threaded bb.js proving), the `/svc/enclave` reverse
   proxy (the oxide TEE origin is bare-IP `http://`, which an HTTPS page can't fetch directly), and
   the SPA fallback — with `/assets/*` and extensioned paths excluded, because index.html served
   where `sqlite3.wasm` was expected hangs the PXE boot.
3. Launches the user's installed Chrome in a dedicated profile with
   `--host-resolver-rules=MAP <hostname>:443 127.0.0.1:<port>` and
   `--ignore-certificate-errors-spki-list=<fingerprint>`, so Chrome renders the local bundle at the
   real production origin.
4. Shuts the server down when Chrome exits.

Because the page origin is the production origin, Chrome's ordinary WebAuthn relying-party check
passes: passkeys registered under the built bundle's RP ID (`zkmoney-web-wallet.vercel.app` for a
testnet-tier build — the hosted wallet's RP) are offered by the platform authenticator. Real Chrome
is required — Electron's own Chromium has no iCloud Keychain / Google Password Manager passkey
integration. The X-OAuth onboarding callback also works unchanged: account-service's registered
redirect URI is `<origin>/auth/x/callback`, and that origin resolves to the local server inside the
launched profile.

## Build & run

Not a pnpm workspace member (own npm lockfile — keeps the Electron download out of root `pnpm i`).
The repo root declares npm workspaces over `packages/*`, so plain `npm install` here would climb to
the root and choke on `workspace:*` deps — use the flag (or `npm run setup`):

```shell
cd packages/web-wallet-desktop
npm install --workspaces=false

# Bundle the wallet (full monorepo chain: contracts → front-core → vite build).
# The committed config targets the LOCAL SANDBOX (web-wallet's own env.ts defaults),
# so this works as-is against `aztec start --local-network` + the local services:
npm run build:web
# SKIP_MONOREPO_BUILD=1 npm run build:web     # fast path when front-core is already built

# For a real tier, override the target via shell env (shell wins over desktop.env),
# e.g. testnet — the same six values deploy-web-wallet.yml bakes; the two RPC URLs
# are keyed-provider secrets:
VITE_NETWORK=testnet VITE_NODE_URL=https://… VITE_L1_RPC_URL=https://… \
  VITE_REGISTRY_URL=https://addresses.staging.zk.money \
  VITE_ACCOUNT_SERVICE_URL=https://account.staging.zk.money \
  VITE_PASSKEY_RP_ID=zkmoney-web-wallet.vercel.app \
  npm run build:web

npm start                                     # dev run (electron .)
npm test                                      # headless smoke test (server/proxy/tls/chrome args)
npm run dist:mac|dist:win|dist:linux          # installers (unsigned in v1)
```

`scripts/build-web.sh` mirrors `.github/workflows/deploy-web-wallet.yml`: same env keys baked into
`.env.production`, same build order, same grep guard that the baked values actually reached the
bundle. Like web-wallet itself, the committed defaults are the local-sandbox values and a
deployment/packaging pipeline is expected to supply the real tier — for testnet that pipeline must
also point `config/default.json` at the tier (`hostname` = the passkey RP origin, `proxies` →
`/svc/enclave` = the oxide TEE ELB from `packages/web-wallet/vercel.json`) before packaging, since
`default.json` ships inside the app.

## Configuration

`config/default.json` — `hostname` (impersonated origin = passkey RP ID; changing it
auto-regenerates the TLS cert on next launch), `startPath`, `windowMode` (`app` = chromeless
window), `proxies` (path prefix → target origin), `spaFallback`, `contentSecurityPolicy` (default
`null` — production ships no CSP, and a strict one bricks wasm proving), `includeTestTypeFlag`,
`certificateDays`.

The committed defaults are the local-sandbox pairing of web-wallet's dev setup:
`hostname: "localhost"`, `localPort: 5173` and the same proxy targets as `vite.config.ts`'s
`backendProxies` (`/svc/account` → `localhost:5060`, `/svc/enclave` → `localhost:5071`). `localhost`
is a special hostname: Chrome opens `https://localhost:<port>` directly with no
`--host-resolver-rules` mapping (localhost is already a valid passkey RP). The port must then be
stable — it's part of the origin, so it partitions storage and anchors the local X-OAuth redirect
(`localhost:5173`, same as `vite preview`); don't run the desktop app and a vite server at once. Any
real hostname gets the MAP rule so the production origin resolves to the local server (the port
disappears behind `:443`, so `localPort: 0` = any free port is fine); on testnet the enclave proxy
target is the oxide TEE ELB — the same literal as web-wallet's `vercel.json` rewrite.

Runtime env overrides: `OBSIDION_LOCAL_HOSTNAME`, `OBSIDION_LOCAL_START_PATH`,
`OBSIDION_LOCAL_TEST_TYPE=0`, `OBSIDION_ENCLAVE_TARGET`, `CHROME_PATH`.

Retargeting (testnet today, `wallet.zk.money` later) is a config + rebundle change: `hostname` +
enclave proxy target here, the `VITE_*` block via shell env over `config/desktop.env`, re-run
`build:web`. Keep `hostname` and `VITE_PASSKEY_RP_ID` equal — passkeys fail on any mismatch.

## Security notes

User-facing caveats (single window, per-profile state, per-platform passkey availability, unsigned
installer warnings) live in [USER-GUIDE.md](./USER-GUIDE.md). The developer-relevant ones:

- **The local bundle executes under the production origin.** Treat packaging, signing, and
  distribution of this app as security-critical: whoever can modify the bundle can act as the wallet
  origin. `--host-resolver-rules` / `--ignore-certificate-errors-spki-list` / `--test-type` are
  Chrome testing mechanisms; this needs a dedicated security review before consumer distribution.
- **The basic-auth gate does not apply locally** — it's Vercel edge middleware, intentionally absent
  from the static bundle.
- v1 builds are unsigned: macOS needs right-click → Open (Gatekeeper), Windows shows SmartScreen
  warnings.

## Releasing

`.github/workflows/release-web-wallet-desktop.yml` builds the bundle once on Linux (same
`WEB_WALLET_*` vars/secrets and caches as `deploy-web-wallet.yml`), packages installers on a
macos/windows/ubuntu matrix (composing `config/default.json` for the tier — hostname from
`WEB_WALLET_PASSKEY_RP_ID`, enclave target parsed from web-wallet's `vercel.json`), and attaches
them to a draft GitHub release. Trigger: push a `desktop-v*` tag (the suffix becomes the installer
version), or `workflow_dispatch` for artifacts without a release. **Currently disabled**: it no-ops
until the repo variable `WEB_WALLET_DESKTOP_RELEASE_ENABLED` is set to `true`.

## Follow-ups

Code signing + macOS notarization; auto-update (after signing); `wallet.zk.money` migration once the
web wallet itself moves (U9); Windows registry App-Paths Chrome lookup.
