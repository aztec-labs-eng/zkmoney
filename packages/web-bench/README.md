# @obsidion/web-bench

A minimal, single-page web app for benchmarking **WASM proving** of Aztec transactions
through the ObsidionAccount (alpha, WebAuthn) + Obsidion USDC, with fees paid via our
custom `sponsorFPC`.

Sandbox-only. No testnet, no mainnet wiring.

## Why this exists

We want a clean apples-to-apples number for an in-browser ObsidionAccount transfer, so we
can compare it against the mobile (native JSI) prover. The app runs a full in-browser PXE
with the WASM prover enabled and a multi-threaded barretenberg build. Per-kernel proving
timings are logged by the PXE fork (`pxe:bb:wasm:bundle`) straight to the DevTools console.

Out of scope: stats/averaging (it's one-shot — re-click to re-run), on-page log panel, or
any UI beyond four buttons.

## Prerequisites

- Node >= 20.10.0, pnpm 9.14.4
- `aztec` CLI >= 4.1.0-rc.4 (check with `aztec --version`)
- Workspace deps built: `@obsidion/sdk`, `@obsidion/contracts`, `@aztec/pxe` (our fork).
  The root `pnpm install` plus SDK/PXE/contracts builds handle this; CI builds
  them in the usual order.

## First-time setup

```bash
# From the repo root
pnpm install
```

Then run the three services below.

## Running (three terminals)

```bash
# Terminal 1 — sandbox (~30-45s until reachable on :8080)
aztec start --local-network

# Terminal 2 — deploy sandbox contracts (first run, or after a sandbox restart)
cd packages/backend
pnpm oxide:sandbox:deploy    # oxide-owned token/portal stack (the token comes from here)
pnpm run:deploy -n sandbox   # Obsidion contract graph (idempotent; deploys to the slot clients read)

# Terminal 3 — address registry (default port 8082; matches the hardcoded URL)
cd packages/backend/address-registry
npx tsx serve.ts

# Terminal 4 — the bench app
cd packages/web-bench
pnpm dev
```

Open the printed URL (default `http://localhost:5173/`).

The L1 bridge / token / portal stack is oxide-owned and comes from `pnpm oxide:sandbox:deploy`;
`pnpm run:deploy -n sandbox` restores the Obsidion L2 state after every sandbox restart
(idempotent — the on-chain inventory decides what redeploys, no force flag needed).

## The four buttons

1. **Create Account** — generates an Fr master secret + a platform passkey (WebAuthn
   P-256). Stores `{secretKeyHex, credentialId, pubkeyHex}` in `localStorage` under
   `web-bench:account:v1`. No tx yet.
2. **Faucet (drip via bridge)** — funds the account (≈100 units via the bridge faucet flow). This is the
   first on-chain tx for the account, so it also **deploys + initializes** the
   ObsidionAccount via `entrypoint_setup`. Slower than a steady-state transfer.
3. **Transfer 1 USDC (BENCHMARK)** — `TokenService.sendToken(RECIPIENT, "1")`, private →
   private, paid via `sponsorFPC`. This is the run whose proving timings matter. Open
   DevTools → Console for the per-kernel breakdown.
4. **Wipe & Restart** — clears `localStorage` + every IndexedDB database the page holds
   (including the PXE store), then reloads. Do this after a sandbox restart so the app
   forgets a now-nonexistent account.

## What's hardcoded (edit `src/constants.ts`)

| Constant | Value |
|---|---|
| `NODE_URL` | `http://localhost:8080` |
| `REGISTRY_URL` | `http://localhost:8082/addresses` |
| `TRANSFER_RECIPIENT` | `0x27ca251d6b…0cdb0` (throwaway) |
| `TRANSFER_AMOUNT` | `1` (USDC) |
| `FAUCET_AMOUNT` | `100` (USDC) |

## How the WASM prover is wired

- `ObsidionWallet.create(node, { proverEnabled: true })` — enables proving.
- The PXE fork's `client/bundle` entrypoint defaults to `BBBundlePrivateKernelProver` +
  `WASMSimulator` when no prover is injected, so no manual wiring is needed.
- `vite.config.ts` sets `Cross-Origin-Opener-Policy: same-origin` +
  `Cross-Origin-Embedder-Policy: require-corp`, which enables `SharedArrayBuffer` →
  `crossOriginIsolated === true` → bb.js auto-picks the multi-threaded barretenberg
  build. Thread count defaults to `navigator.hardwareConcurrency`.

Verify in the browser console:
```js
crossOriginIsolated            // true
typeof SharedArrayBuffer       // "function"
```

## Fees

We intentionally go through our own `sponsorFPC` (address fetched from the local
address-registry under `<CONTRACT_SERVICE_VERSION>.sandbox.sponsorFPC`), **not** the generic `SponsoredFPC`
that ships with `aztec.js`. `ObsidionWallet.getDefaultSendOptions` picks
`ObsidionFeeJuicePaymentMethod` for `FPCPaymentType.SPONSOR_FPC`, so no extra wiring is
needed — it's whatever the default send options resolve to.

## Files

```
src/
  main.tsx           # React root — no StrictMode (avoids double PXE init)
  App.tsx            # Boot flow + four buttons
  bench.ts           # initBench / createAccount / runFaucet / runTransfer / wipe
  alphaAuth.ts       # Browser AlphaAuthService — WebAuthn create + signFn
  constants.ts       # Hardcoded URLs, recipient, amounts
  index.css          # Tailwind preflight
  mocks/             # Browser shims for fs / os / module / async_hooks / node-util
vite.config.ts       # Node polyfills + mocks aliases + COOP/COEP headers
tailwind.config.js
tsconfig.json
```

## Troubleshooting

- **`Cannot resolve artifact for …`** — artifacts resolve from the bundled set or the PXE
  cache, and both came up empty. Fix: `useHardcodedArtifact: true` in `bench.ts` (already
  set — this note is for when you re-fork).
- **`Contract instance not found` during boot** — the address-registry has stale sandbox
  addresses. Rerun `pnpm run:deploy -n sandbox` (and `pnpm oxide:sandbox:deploy` first if the
  oxide token/portal stack is gone too).
- **`crossOriginIsolated` is `false`** — the dev server isn't sending COOP/COEP. Verify
  with `curl -sI http://localhost:5173/ | grep -i cross-origin`.
- **Passkey prompt appears twice per tx** — expected. The tx signs an inner authwit and
  the outer entrypoint hash; the alpha account takes two signatures on the first
  (`entrypoint_setup`) tx.
- **Double `Started PXE` log in dev** — only happens if StrictMode is re-enabled.
  `main.tsx` omits it intentionally.
- **Sandbox restarted** — on-chain addresses are gone. Click **Wipe & Restart**, rerun
  the deploy command, then reload.

## Extending

- **Different token** — swap `"USDC"` in `attachAccount` (`bench.ts:~104`) for any
  `ContractName` present in the registry; the ContractService will resolve the address.
- **Different sender/recipient amount** — `TRANSFER_AMOUNT` / `FAUCET_AMOUNT` in
  `constants.ts`.
- **Single-threaded comparison** — drop the COOP/COEP headers in `vite.config.ts` and
  bb.js will fall back to the single-threaded build. Useful if you want to isolate the
  threading benefit.
- **Thread count override** — pass `{ proverOrOptions: { threads: N } }` as the third
  argument to `ObsidionWallet.create` in `bench.ts`. Defaults to `hardwareConcurrency`.
