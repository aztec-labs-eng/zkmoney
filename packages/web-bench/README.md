# @obsidion/web-bench

A minimal, single-page web app for benchmarking **WASM proving** of Aztec transactions
through the ObsidionAccount (alpha, WebAuthn) + Obsidion USDC, with fees paid via our
custom `sponsorFPC`.

Sandbox-only. No testnet, no mainnet wiring.

## Why this exists

We want a clean apples-to-apples number for an in-browser ObsidionAccount transfer. The app runs a full in-browser PXE
with the WASM prover enabled and a multi-threaded barretenberg build. Per-kernel proving
timings are logged by `@aztec-labs/pxe` (`pxe:bb:wasm:bundle`) straight to the DevTools console.

Out of scope: stats/averaging (it's one-shot — re-click to re-run), on-page log panel, or
any UI beyond three buttons.

## Prerequisites

- Node >= 20.10.0, pnpm 9.14.4
- `aztec` CLI >= 4.1.0-rc.4 (check with `aztec --version`)
- Workspace deps built: `@obsidion/sdk`, `@obsidion/contracts`.
  The root `pnpm install` plus SDK/contracts builds handle this; CI builds
  them in the usual order.

## First-time setup

```bash
# From the repo root
pnpm install
```

Then run the four services below.

## Running (four terminals)

```bash
# Terminal 1 — sandbox (~30-45s until reachable on :8080)
aztec start --local-network

# Terminal 2 — deploy sandbox contracts (first run, or after a sandbox restart)
cd packages/tooling/sandbox-env
pnpm oxide:sandbox:deploy    # oxide-owned token/portal stack (the token comes from here)
pnpm deploy:contracts        # Obsidion contract graph (idempotent; deploys to the slot clients read)

# Terminal 3 — config-service, serving the sandbox profile on :8083
cd packages/backend/config-service
pnpm generate:sandbox --envelope ../../tooling/l2-contracts-deployer/.deploy-state/sandbox/manifest-slice.json --holdings ../../tooling/sandbox-env/holdings.json   # after any redeploy above
pnpm serve

# Terminal 4 — the bench app
cd packages/web-bench
pnpm dev
```

Open the printed URL (default `http://localhost:5173/`).

The bench reads its node URL and contract addresses from the sandbox profile at
`http://localhost:8083/profiles/sandbox.json`. Point it elsewhere with
`VITE_CONFIG_PROFILE_URL` — it refuses any document whose `network` is not `sandbox`, so a
staging URL fails before a PXE is created rather than benchmarking a deployed tier.

The L1 bridge / token / portal stack is oxide-owned and comes from `pnpm oxide:sandbox:deploy`;
`pnpm deploy:contracts` restores the Obsidion L2 state after every sandbox restart
(idempotent — the on-chain inventory decides what redeploys, no force flag needed).

## The three buttons

1. **Create Account** — generates an Fr master secret + a platform passkey (WebAuthn
   P-256). Stores `{secretKeyHex, credentialId, pubkeyHex}` in `localStorage` under
   `web-bench:account:v1`. No tx yet.
2. **Transfer 1 USDC (BENCHMARK)** — `TokenService.sendToken(RECIPIENT, "1")`, private →
   private, paid via `sponsorFPC`. This is the run whose proving timings matter. Open
   DevTools → Console for the per-kernel breakdown.
3. **Wipe & Restart** — clears `localStorage` + every IndexedDB database the page holds
   (including the PXE store), then reloads. Do this after a sandbox restart so the app
   forgets a now-nonexistent account.

## Where config comes from

The node URL and every contract address come from the sandbox config profile at runtime — see
`src/bootConfig.ts` and the note above. Only the benchmark's own parameters are constants:

| Constant (`src/constants.ts`) | Value |
|---|---|
| `TRANSFER_RECIPIENT` | `0x27ca251d6b…0cdb0` (throwaway) |
| `TRANSFER_AMOUNT` | `1` (USDC) |

## How the WASM prover is wired

- `ObsidionWallet.create(node, { proverEnabled: true })` — enables proving.
- `@aztec-labs/pxe`'s `client/bundle` entrypoint defaults to `BBBundlePrivateKernelProver` +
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

We intentionally go through our own `sponsorFPC` (address taken from the profile snapshot),
**not** the generic `SponsoredFPC`
that ships with `aztec.js`. `ObsidionWallet.getDefaultSendOptions` picks
`ObsidionFeeJuicePaymentMethod` for `FPCPaymentType.SPONSOR_FPC`, so no extra wiring is
needed — it's whatever the default send options resolve to.

## Files

```
src/
  main.tsx           # React root — no StrictMode (avoids double PXE init)
  App.tsx            # Boot flow + three buttons
  bench.ts           # initBench / createAccount / runTransfer / wipe
  alphaAuth.ts       # Browser AlphaAuthService — WebAuthn create + signFn
  bootConfig.ts      # Sandbox profile resolution (node URL + address snapshot)
  constants.ts       # Benchmark recipient + amount
  index.css          # Tailwind preflight
  mocks/             # Browser shims for fs / os / module / async_hooks / node-util
vite.config.ts       # Node polyfills + mocks aliases + COOP/COEP headers
tailwind.config.js
tsconfig.json
```

## Troubleshooting

- **`Cannot resolve artifact for …`** — the address maps to no known contract name, so no
  bundled artifact applies, and the PXE cache came up empty. Fix: register the contract in
  PXE first, or look the artifact up by contract name.
- **`Contract instance not found` during boot** — the sandbox profile carries stale addresses.
  Rerun `pnpm deploy:contracts` in `packages/tooling/sandbox-env` (and `pnpm oxide:sandbox:deploy`
  first if the oxide token/portal stack is gone too), then regenerate the profile with
  `pnpm generate:sandbox --envelope <envelope> --holdings <holdings.json>` in `packages/backend/config-service`.
- **`refuses profile … network "testnet"`** — `VITE_CONFIG_PROFILE_URL` points at a deployed tier.
  This is a sandbox-only tool and refuses before creating a PXE.
- **`crossOriginIsolated` is `false`** — the dev server isn't sending COOP/COEP. Verify
  with `curl -sI http://localhost:5173/ | grep -i cross-origin`.
- **Passkey prompt appears twice per tx** — expected. The tx signs an inner authwit and
  the outer entrypoint hash.
- **Double `Started PXE` log in dev** — only happens if StrictMode is re-enabled.
  `main.tsx` omits it intentionally.
- **Sandbox restarted** — on-chain addresses are gone. Click **Wipe & Restart**, rerun
  the deploy command, then reload.

## Extending

- **Different token** — swap `"USDC"` in `attachAccount` for any `ContractName` the profile
  snapshot carries; the ContractService resolves the address.
- **Different amount** — `TRANSFER_AMOUNT` in `constants.ts`.
- **Single-threaded comparison** — drop the COOP/COEP headers in `vite.config.ts` and
  bb.js will fall back to the single-threaded build. Useful if you want to isolate the
  threading benefit.
- **Thread count override** — pass `{ proverOrOptions: { threads: N } }` as the third
  argument to `ObsidionWallet.create` in `bench.ts`. Defaults to `hardwareConcurrency`.
