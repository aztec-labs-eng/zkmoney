# web-wallet-desktop — run the web wallet locally

An Electron launcher that lets a user run the zk.money web wallet entirely on their own machine,
with the passkeys they registered on the hosted wallet still working.

This README is for developers building and releasing the app. For the other audiences:

- [USER-GUIDE.md](./USER-GUIDE.md) — end-user guide: what the app does, caveats, troubleshooting.
- [HOW-IT-WORKS.md](./HOW-IT-WORKS.md) — detailed explanation of the origin trick, written for users
  who want to understand what the app does to their machine.

Both docs are also published on the download page (`packages/desktop-download-web` bundles them at
build time and serves them at `download.zk.money/guide` and `/how-it-works`) — edits here go live on
the next page deploy, which the deploy workflow triggers automatically when either file changes.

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
npm run dist:mac|dist:win|dist:linux          # installers (signing: see Security notes)
```

`scripts/build-web.sh` mirrors `.github/workflows/deploy-web-wallet.yml`: same env keys baked into
`.env.production`, same build order, same grep guard that the baked values actually reached the
bundle. Like web-wallet itself, the committed defaults are the local-sandbox values and a
deployment/packaging pipeline is expected to supply the real tier — for testnet that pipeline must
also point `config/default.json` at the tier (`hostname` = the passkey RP origin, `proxies` →
`/svc/enclave` = the oxide TEE ELB from `packages/web-wallet/vercel.json`) before packaging, since
`default.json` ships inside the app. The desktop deliberately ships without Predicate screening — no
`VITE_PREDICATE_*` baked, no `/svc/predicate` proxy; oxide's relayer enforces its policy at sweep
time regardless of sender.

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
(`localhost:5173`, same as `vite preview`); don't run the desktop app and a vite server at once —
the loser gets a fatal "listen EADDRINUSE: address already in use 127.0.0.1:5173" at startup, and
the app must not silently move ports, since in localhost mode the port is part of the origin and a
different one would present an empty wallet. Shipped tier builds are immune: their composed config
sets `localPort: 0` (any free port), which is why this failure is absent from USER-GUIDE.md. Any
real hostname gets the MAP rule so the production origin resolves to the local server (the port
disappears behind `:443`, so `localPort: 0` = any free port is fine); on testnet the enclave proxy
target is the oxide TEE ELB — the same literal as web-wallet's `vercel.json` rewrite.

Runtime env overrides: `OBSIDION_LOCAL_HOSTNAME`, `OBSIDION_LOCAL_START_PATH`,
`OBSIDION_LOCAL_TEST_TYPE=0`, `OBSIDION_ENCLAVE_TARGET`, `OBSIDION_L1_RPC_URL`, `OBSIDION_NODE_URL`,
`CHROME_PATH`.

Branding: `build/icon.png` (the wallet logo, from front-core's `obsidionLogos`) is the
electron-builder app-icon source — auto-converted to icns/ico/png per platform at package time.
`assets/favicon.svg` (same logo) is served by the local server at `/favicon.ico` + `/favicon.svg`
for both the wallet window and the settings page — the wallet bundle ships no favicon of its own; if
it ever does, the web-root file wins. `assets/Sen-VariableFont.ttf` (copied from
`design-system/fonts/`) is served at `/desktop-assets/Sen-VariableFont.ttf` so the settings page
renders in the design system's Sen face; its styles mirror the `@obsidion/web-ds` tokens (kept in
sync by hand — the page is standalone HTML).

## Outage resilience (endpoint overrides + registry snapshot)

The app is meant to keep working when zk.money's hosting is down, so the endpoints it depends on
degrade in two ways:

- **L1 RPC, Aztec node, and enclave URLs — user-overridable at runtime.** Precedence per key: env
  var (`OBSIDION_L1_RPC_URL` / `OBSIDION_NODE_URL` / `OBSIDION_ENCLAVE_TARGET`) > `endpoints.json`
  in the app's user-data dir > the baked/config default. The L1 and node values are injected into
  the served `index.html` as `window.__ZKMONEY_ENDPOINTS__`, which web-wallet's `env.ts` reads ahead
  of the baked env — so a packaged app retargets with no rebuild; the enclave value retargets the
  `/svc/enclave` proxy live (transport only — the TEE must still pass attestation). Only
  non-trust-anchor endpoints are exposed: the registry and oxide-manifest URLs stay non-editable
  until those documents are signed. A "Reset all to defaults" button clears every override. Users
  edit them on the **settings page** at `/desktop-settings`: served by the local server (part of
  this package, not the wallet bundle, so it works even when the wallet can't boot). Reachable four
  ways — the app opens it automatically when the startup probe finds the effective L1 RPC
  unresponsive, via the platform entry point ("Endpoint Settings…" on the macOS Dock menu; a tray
  icon in the Windows/Linux notification area — either opens a second Chrome window, safe alongside
  the wallet since the page never touches the PXE lock), via the `--settings` CLI flag
  (`open -a "zk.money Desktop" --args --settings`), or by navigating there. Mutations are gated by a
  per-boot token so wallet-origin scripts can't rewrite endpoints. Endpoints are read at wallet
  launch, so "Save & relaunch wallet" restarts the Chrome window to apply them; "Reset all to
  defaults" only clears the form fields — nothing changes until Save & relaunch.
- **Address registry — bundled snapshot fallback, no user action.** `build-web.sh` snapshots the
  registry document into `registry-snapshot/` at bundle time, wallet registry reads are routed
  through the local `/svc/registry` proxy, and when the live registry is unreachable (network error
  or 5xx) the proxy serves the snapshot instead (marked with an
  `X-Zkmoney-Registry-Fallback: snapshot` response header). Contract addresses roll rarely, so a
  build-time snapshot stays valid; `meta.json` records when and where it was fetched, and the
  settings page displays it.

Account-service has deliberately no override: it only gates onboarding (X sign-in, sponsored
claims), which is single-origin by design — when zk.money is down, existing accounts keep working
and new registrations don't.

## L1 transactions (the submit helper)

The dedicated Chrome profile has no wallet extensions, so anything needing an L1 signature (e.g.
funding a SIPA deposit) runs through the **L1 submit bridge**: the wallet prepares the full
transaction and POSTs it to its own origin (`/desktop/l1-submit`, injected as
`window.__ZKMONEY_DESKTOP_BRIDGE__`); the launcher stores it under an unguessable 128-bit id and
opens `http://127.0.0.1:<port>/submit/<id>` in the user's **default** browser — where their real
MetaMask lives — via a second, plain-HTTP loopback listener (plain HTTP because the main server's
certificate names the impersonated hostname; `http://127.0.0.1` is a secure context and injected
wallets work there). The helper page shows the prepared summary and hands the transaction to the
injected wallet, whose own confirmation UI is the review step; on success it reports the tx hash
back, and the wallet (polling same-origin) resumes with receipt-watching over its own RPC. One
pending submission at a time (a new one supersedes the old), 30-minute TTL, page-side failures are
retryable, and a wallet-side poll timeout strands nothing — a late-approved transfer is still an
ordinary send to the deposit address, which SIPA discovery credits on a later sync. The same
mechanism is the intended channel for future self-submitted flows (e.g. rollup-exit refunds).

Retargeting (testnet today, `wallet.zk.money` later) is a config + rebundle change: `hostname` +
enclave proxy target here, the `VITE_*` block via shell env over `config/desktop.env`, re-run
`build:web`. Keep `hostname` and `VITE_PASSKEY_RP_ID` equal — passkeys fail on any mismatch.

## Security notes

User-facing caveats (single window, per-profile state, per-platform passkey availability) live in
[USER-GUIDE.md](./USER-GUIDE.md). The developer-relevant ones:

- **The local bundle executes under the production origin.** Treat packaging, signing, and
  distribution of this app as security-critical: whoever can modify the bundle can act as the wallet
  origin. `--host-resolver-rules` / `--ignore-certificate-errors-spki-list` / `--test-type` are
  Chrome testing mechanisms; this needs a dedicated security review before consumer distribution.
- **The basic-auth gate does not apply locally** — it's Vercel edge middleware, intentionally absent
  from the static bundle.
- **Signing**: unsigned builds need right-click → Open past Gatekeeper (macOS) or a SmartScreen
  click-through (Windows). Release builds sign + notarize macOS automatically when the signing
  secrets are configured — see Releasing below. A local `dist:mac` signs only if the keychain holds
  a Developer ID identity (set `CSC_IDENTITY_AUTO_DISCOVERY=false` to force unsigned). Windows
  signing is pending a cloud-signing service (post-2023, code-signing certs must live in HSMs;
  electron-builder supports Azure Trusted Signing natively when we procure it). Linux has no
  OS-level signing; releases ship a `SHA256SUMS` file.

## Releasing

`.github/workflows/release-web-wallet-desktop.yml` builds the bundle once on Linux (same
`WEB_WALLET_*` vars/secrets and caches as `deploy-web-wallet.yml`), packages installers on a
macos/windows/ubuntu matrix (composing `config/default.json` for the tier — hostname from
`WEB_WALLET_PASSKEY_RP_ID`, enclave target parsed from web-wallet's `vercel.json`), and attaches
them — plus a `SHA256SUMS` file — to a draft GitHub release. Trigger: push a `desktop-v*` tag (the
suffix becomes the installer version), or `workflow_dispatch` for artifacts without a release.
**Currently disabled**: it no-ops until the repo variable `WEB_WALLET_DESKTOP_RELEASE_ENABLED` is
set to `true`.

**macOS signing + notarization** activates automatically when these repo secrets exist (absent →
deterministic unsigned build, so releases never block on credentials):

| Secret                                | Value                                                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DESKTOP_MAC_CSC_LINK`                | base64 of the Developer ID Application `.p12` (export from the team's Apple Developer account — a different certificate type from the iOS distribution cert) |
| `DESKTOP_MAC_CSC_KEY_PASSWORD`        | the `.p12` password                                                                                                                                          |
| `DESKTOP_APPLE_ID`                    | Apple ID on the team (enables notarization)                                                                                                                  |
| `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD` | app-specific password for that Apple ID                                                                                                                      |
| `DESKTOP_APPLE_TEAM_ID`               | the team id (`YL5MS3Z639`)                                                                                                                                   |

With only the first two set, builds are signed but not notarized; all five gives sign + notarize +
staple.

**Windows signing (Azure Trusted Signing)** is wired the same way — it activates when all six of
these secrets exist and builds unsigned when the first is absent (a partial set fails the build
rather than shipping unsigned by accident):

| Secret                                   | Value                                                                                   |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| `DESKTOP_WIN_AZURE_TENANT_ID`            | Entra tenant id of the Azure subscription                                               |
| `DESKTOP_WIN_AZURE_CLIENT_ID`            | service principal with the Trusted Signing Certificate Profile Signer role              |
| `DESKTOP_WIN_AZURE_CLIENT_SECRET`        | that service principal's client secret                                                  |
| `DESKTOP_WIN_AZURE_ENDPOINT`             | the Trusted Signing account's region endpoint, e.g. `https://eus.codesigning.azure.net` |
| `DESKTOP_WIN_AZURE_CODE_SIGNING_ACCOUNT` | the Trusted Signing account name                                                        |
| `DESKTOP_WIN_AZURE_CERT_PROFILE`         | the certificate profile name inside that account                                        |

The code side is complete; what remains is procurement (see Follow-ups): an Azure subscription with
a Trusted Signing account, and Microsoft's identity validation of the legal entity — that validation
is also what determines the certificate's publisher name.

### One-time enablement runbook

This section walks an admin through everything that has to be set up **once** before desktop
releases can ship. Nothing here changes code, and every step is safe to repeat. When you are done,
shipping a release is simply: push a tag, then publish the draft release that appears.

Three names come up throughout:

- **`dl.zk.money`** — where the installer files themselves are served from. An S3 bucket behind
  CloudFront, created by Terraform in step 1 and filled by
  `.github/workflows/publish-desktop-cdn.yml` every time a full release is published.
- **`dl.staging.zk.money`** — the same thing for pre-releases, in the staging AWS account. A release
  marked **pre-release** on GitHub syncs here instead of prod, so a build can be exercised end to
  end before it reaches anyone's download page.
- **`download.zk.money`** — the public download page (`packages/desktop-download-web`). It reads
  `dl.zk.money/desktop/latest.json` in the browser, so it always shows the newest release without
  being redeployed. Its `staging` Vercel environment points at the staging index instead.

> **⚠ Choose `dl.zk.money` for good — it is effectively permanent.** The address is written into
> every published `latest.json`, and once auto-update ships, every installed app will poll it for
> updates forever. Treat it like the passkey RP ID: picked once, deliberately. Moving it later would
> strand every app already installed.

**Step 1 — Create the CDN (Terraform).**

Apply `iac/desktop-deployment` once per tier — `-var environment=prod` and
`-var environment=staging`, each with that account's credentials (`iac/desktop-deployment/README.md`
has the exact init/plan lines). Each apply creates the tier's bucket
(`obsidion-prod-desktop-downloads` / `obsidion-staging-desktop-downloads`), the CloudFront
distribution in front of it (versioned files cached forever, `latest*` files for 60 seconds), and
the `dl.<zone>` DNS record with its TLS certificate. Nothing else is needed for those domains — they
work as soon as the apply finishes. Staging is optional if you don't want a pre-release channel, but
the rest of this runbook assumes both.

Then give the publish workflow a way in. In `iac/accounts/prod` (and `iac/accounts/nonprod` for
staging), set two variables and apply:

- `desktop_downloads_distribution_id` — the distribution id that tier's first apply printed. This
  narrows the workflow's cache-invalidation permission to just this distribution.
- `desktop_publish_allow_latest_delete = true` — the publish job mirrors the newest release into
  `desktop/latest/` and deletes the previous version's files from it; this lets it do that, and only
  inside that folder.

These applies create the `github-actions-desktop-publish-prod` and
`github-actions-desktop-publish-staging` AWS roles that the publish workflow assumes. No long-lived
AWS keys are stored anywhere.

**Step 2 — Create the `desktop-release` environment on GitHub.**

In the repo, go to **Settings → Environments** and create an environment named `desktop-release`.
Both AWS roles from step 1 only trust publish jobs running inside this environment — without it,
every publish run fails when it tries to sign in to AWS. One environment covers both channels; which
role a run assumes is decided by whether the release is marked pre-release. You don't need to add
required reviewers: a human clicking "publish" on the draft release is already the approval step.

**Step 3 — Fill in the GitHub variables and secrets.**

In **Settings → Secrets and variables → Actions**, add:

| Name                                 | Kind   | Value                                                                 |
| ------------------------------------ | ------ | --------------------------------------------------------------------- |
| `WEB_WALLET_DESKTOP_RELEASE_ENABLED` | var    | `true` — the shared on/off switch for the release + publish workflows |
| `AWS_DESKTOP_PUBLISH_ROLE`           | secret | role ARN from `iac/accounts/prod` output `desktop_publish_role_arn`   |
| `DESKTOP_S3_BUCKET`                  | var    | prod `desktop_downloads_bucket` output                                |
| `DESKTOP_CDN_DISTRIBUTION_ID`        | var    | prod `desktop_downloads_distribution_id` output                       |
| `DESKTOP_DL_BASE_URL`                | var    | `https://dl.zk.money/desktop` (no trailing slash)                     |
| `DESKTOP_CDN_AWS_REGION`             | var    | `eu-west-2` — both buckets                                            |

And, for the pre-release channel:

| Name                                  | Kind   | Value                                                                  |
| ------------------------------------- | ------ | ---------------------------------------------------------------------- |
| `AWS_DESKTOP_PUBLISH_ROLE_STAGING`    | secret | role ARN from `iac/accounts/nonprod` output `desktop_publish_role_arn` |
| `DESKTOP_STAGING_S3_BUCKET`           | var    | staging `desktop_downloads_bucket` output                              |
| `DESKTOP_STAGING_CDN_DISTRIBUTION_ID` | var    | staging `desktop_downloads_distribution_id` output                     |
| `DESKTOP_STAGING_DL_BASE_URL`         | var    | `https://dl.staging.zk.money/desktop` (no trailing slash)              |

You also need the macOS signing secrets (table above) and the `WEB_WALLET_*` network target shared
with `deploy-web-wallet.yml`.

If a value is missing, the publish job stops with a clear error before touching anything — naming
the channel it was publishing to — and the installers are still attached to the GitHub release
either way, so nothing is lost.

**Step 4 — Create the Vercel project for the download page.**

In the zkpassport Vercel team, create a project named `desktop-download-web`:

- Root Directory: leave **empty** (the deploy workflow runs the CLI with the right directory).
- **Do not connect a Git repository** — the GitHub workflow is meant to be the only deploy path.
- Add a custom environment named `staging` (Project Settings → Environments); pushes to `next`
  deploy there. On that environment set
  `VITE_LATEST_JSON_URL=https://dl.staging.zk.money/desktop/latest.json`, so the staging page shows
  pre-releases instead of prod's latest.
- Attach the `download.zk.money` domain to production.

Then add the repo secret `VERCEL_DESKTOP_DOWNLOAD_WEB_PROJECT_ID` with the project's id. The shared
`VERCEL_ORG_ID` and `VERCEL_TOKEN` already exist and are reused.

**Step 5 — Finish the DNS for the page.**

The Vercel project's **Domains** tab shows the CNAME target for `download.zk.money`. Put it in place
of the placeholder on the `download` record in `iac/accounts/prod/dns.tf` and apply once more.
(`dl.zk.money` needs no manual step — step 1 covered it fully.)

**Step 6 — Cut the first release from a commit that has the publish workflow.**

GitHub runs `release:` workflows from the code **as of the tag's commit**. So the first tag you
publish must point at a commit that already contains `publish-desktop-cdn.yml` — publishing a
release for an older tag will never trigger the CDN sync.

**What a release looks like from now on:**

1. Push a `desktop-v*` tag — the build workflow attaches installers (signed, when the secrets exist)
   and `SHA256SUMS` to a **draft** GitHub release.
2. A human checks the draft and clicks **publish**.
3. The publish workflow copies everything to `dl.zk.money` and refreshes `latest.json` —
   `download.zk.money` shows the new version with no page redeploy.
4. Load the page once to confirm. Publishing the same release again just re-runs the sync — it is
   safe.

**Shipping a pre-release first.** Tick **Set as a pre-release** on the draft before publishing, and
step 3 goes to `dl.staging.zk.money` instead — same workflow, same tag shape, the staging bucket,
distribution and publish role. The staging download page (the `next` deploy of
`packages/desktop-download-web`) reads that index, so a build can be downloaded, installed and
verified before any user-facing address changes. Prod is untouched until a full release is
published; that later publish is an ordinary release of its own tag, not a promotion of the
pre-release's files.

One maintenance note: the download-verification commands live in two places — USER-GUIDE.md
("Verifying your download", the canonical copy) and `packages/desktop-download-web/src/platform.ts`
— and must stay identical.

## Follow-ups

- auto-update via electron-updater (viable for macOS once signing secrets are configured).
- `wallet.zk.money` migration once the web wallet itself moves (U9)
