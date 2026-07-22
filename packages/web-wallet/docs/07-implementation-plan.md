---
title: Implementation roadmap
---

# Implementation roadmap

The single ordered path for building the web wallet. Reference docs: [01](./01-x-signup.md) X
signup, [02](./02-sipa-oxide.md) SIPA/TEE, [03](./03-passkeys-prf.md) passkeys/PRF,
[04](./04-account-authwit.md) authwits, [05](./05-fpc-sponsorship.md) fee-system reference,
[10](./10-fpc-eligibility.md) ClaimFPC design, [08](./08-test-plan.md) testing,
[09](./09-v5-migration.md) v5 strategy. Decisions live in the [README](../README.md).

## 1. Current state (implemented and verified)

- **`packages/web-wallet` package**: Vite 8 minimal config (COOP/COEP headers,
  vite-plugin-node-polyfills@0.28.0 for `buffer`/`assert`/`util` — dev works natively on Vite 8;
  the #81 bare-shim workaround survives as a BUILD-ONLY resolveId plugin, since applying it in
  dev breaks the rolldown dep optimizer — one KZG stub, everything else Rolldown handles
  natively), workspace member, CI-able unit tests (29 passing), production build green with the
  full v4.3.0 aztec graph bundled (barretenberg worker chunks emitted natively).
- **UI on `@obsidion/web-ds`** (`packages/design-system`, consumed from source via vite alias +
  tsconfig paths for HMR; two CSS files + the Sen font imported in `main.tsx`):
  `src/ui/AppShell.tsx` centers a phone-width column on the dark canvas (`ZkMoneyRoot` +
  `AuroraBackground`), pins a `TabBarShell` (Home / Activity), and gates screens on PXE boot
  state (spinner splash / error toast); `src/ui/screens/` hold the tab screens with honest empty
  states until wallet flows are wired on v5.
- **Platform seams** (`src/platform/`): `WebStorageAdapter` (localStorage), `WebCryptoProvider`
  (WebCrypto AES-256-GCM, envelope byte-compatible with mobile's `MskDerivedCryptoProvider` —
  proven by cross-decryption tests), `BrowserContractServiceStorage` (network-scoped, self-healing
  on corrupt blobs, oxide-tuple cache).
- **`WebAlphaAuthService`** (`src/platform/auth/`): full browser `AlphaAuthService` — passkey
  ceremony seam (`PasskeyCeremony` interface; `BrowserPasskeyCeremony` is the only
  `navigator.credentials` toucher), PRF→MSK via the sdk's canonical `mskPrf`, memory-only MSK
  (cold session re-derives via assert), chained-assert fallback for security keys, fail-closed on
  no-PRF, rotation semantics, and **two-assertion P-256 pubkey recovery** for the fresh-browser /
  no-identity-map case (tested with real curve signatures).
- **App shell**: `ObsidionCoreProvider` → `initializePXE` → `ObsidionAppProvider` composition with
  all seams injected; `VITE_*` env → network/oxide profile with fail-fast validation.
- **sdk**: canonical `mskPrf.ts` (`obsidion/alpha/auth/`), exported from the barrel; golden parity
  fixture (`scripts/fixtures/mskPrfParity.json`) asserted by sdk + wallet-mobile + web-wallet
  suites (mobile keeps a realm-local copy — the wrapper/module-realm split makes runtime sharing
  impractical; the fixture makes drift impossible).
- **Contracts (compiled on v4.3.0)**: `authorize_intents` on all three account siblings
  ([04](./04-account-authwit.md)); `ClaimFPC` per [10](./10-fpc-eligibility.md) (the spike's
  ObsidionFPC surface was removed after the mechanics moved).
- **Toolchain gotcha**: `~/.aztec/current` may point at a v5 nightly and ignores `VERSION`;
  compile with `PATH=~/.aztec/versions/4.3.0/bin:$PATH ./scripts/build_contracts.sh …` or the
  fresh-VK/bytecode drift class of bugs returns. Worth a loud version assert in the script.

## 2. Remaining path (ordered; each item has an acceptance criterion)

**P1 — Spike B completion: SDK helpers + sandbox e2e. ✅ DONE, superseded by P2.** The shared TS
layer lives at `packages/sdk/src/feePaymentMethod/sponsoredCall.ts` (`buildNoirFunctionCall`,
`buildSponsoredCallBatch`, `computeIntentsOnlySignatureHash`, `computeSetupCombinedSignatureHash`,
`buildIntentCapsule`); the spike's ObsidionFPC surface and its e2e were removed when the
mechanics moved to ClaimFPC (P2), whose suite covers everything the spike proved. Findings that
remain binding on the web client: `NO_FROM` sends have EMPTY note scopes by default (the PXE note
store returns nothing for an empty scope set) — pass `additionalScopes: [fpc, user, …]`; and any
contract whose own notes the PXE must discover (e.g. paylink escrows) needs `publicKeys` from a
known secret registered via `registerAccount`.

**P2 — `ClaimFPC`** per [10](./10-fpc-eligibility.md): **largely DONE (2026-07-20).** The
contract lives at `packages/contracts/contracts/fee_paying/claim_fpc/` with multi-call dispatch,
the typed `ByAddress`/`ByClass` whitelist, the NameClaim + bootstrap-binding eligibility circuit,
single `SubscriptionNote` accounting, per-day/per-user limits mirrored from `sponsor_zk`, and
sponsored account setup as a client-built, `ByClass`-whitelisted batch call to the account's
no-payload setup constructor `entrypoint_setup_intents_only` — the FPC has zero account knowledge
(no typed imports, no key or intent forwarding), and only the no-exec setup variant is
whitelistable, closing the smuggled-payload griefing vector. Config is deploy-time immutable (whole struct in one PublicImmutable, zero
admin surface — redeploy to change anything). The spike surface was removed from ObsidionFPC.
Sandbox e2e green (`test/fpc/claimFpc.test.ts`, synthetic identity): `ByAddress` transfers,
negatives, and `ByClass` via sponsored DIRECT-paylink creation (`deposit` takes an explicit
`sender` — single flow, authorization delegated to the token's from-vs-msg_sender gate; the
escrow pulls funding through the user's collapsed authwit when sponsored). KNOWN GAP:
paylink `claim` pays `msg_sender` — sponsored claiming needs an explicit recipient first.
*Remaining for acceptance:* real oxide Registry/factory constants at deploy, the WASM proving
benchmark (U3); withdraw stays blocked on oxide (U5). Lands in the class-migration event with the
v5 flip.

**P3 — Campaign features** (Figma-paced): onboarding (X session → gasless claim → sponsored
setup, [01 §3](./01-x-signup.md#3-the-decided-web-flow)), balances + activity, SIPA receive
(port `setupSipaDiscovery`/`syncSipaDeposits` wiring — logic is injected-collaborator-pure),
request links, paylink create/claim under ClaimFPC sponsorship. Backend X-session layer is a
parallel backend-team deliverable ([01 §3](./01-x-signup.md#3-the-decided-web-flow)).

**P4 — Design system**: Tailwind v4 + Figma-token pipeline (Tokens Studio → Style Dictionary →
`@theme` CSS variables), Radix primitives + CVA, Storybook as the designer review surface +
Playwright screenshot gate. Dark-only initially. Ramps when screens land in P3.

**P5 — Testnet + hardening** per [08 §5](./08-test-plan.md#5-testnet): profile flip, contract
deploys/registry entries, cross-surface QA matrix ([08 §6](./08-test-plan.md#6-cross-surface-parity-qa-manual-matrix-real-devices)),
observability.

**Parallel track — v5 readiness** per [09](./09-v5-migration.md): standing `spike/aztec-v5`
branch, weekly rebase, allowed-failure CI. Release ships on v5; development never waits.

## 3. Genuine unknowns (flagged; resolve, don't assume)

| # | Unknown | Resolves in | How |
| --- | --- | --- | --- |
| U1 | ~~Account setup/deployment composition under a NO_FROM FPC tx~~ **RESOLVED (P2)**: onboarding is a client-built, `ByClass`-whitelisted batch call to the account's no-payload `entrypoint_setup_intents_only`; no instance publication is needed for private-only contracts — the initializer call emits the init nullifier, the PXE knows the instance locally. Same shape proven for paylink escrows (`deposit` as ByClass-whitelisted initializer call) | — | — |
| U2 | ~~v4.3.0 shapes for `HashedValues.fromCalldata/fromArgs`~~ **RESOLVED (P1)**: public calls hash `[selector, ...args]` via `fromCalldata`, private via `fromArgs`; preimages ride `ExecutionPayload.extraHashedArgs` (`sponsoredCall.ts`) | — | — |
| U3 | WASM proving time for the eligibility circuit (2 k256 verifies + ~5-6 keccaks) and generally for each flow on mid-range hardware | P2 / Spike C matrix | Benchmark web-bench-style on target devices; product signs off on the numbers |
| U4 | ~~Whether `sendMessagesAs` covers note tagging for FPC-entrypoint txs~~ **RESOLVED (P1)**: yes — the sponsor e2e pops the `SubscriptionNote` minted in the prior subscribe tx, proving tagged delivery + discovery under `sendMessagesAs`. Caveats: `NO_FROM` needs explicit `additionalScopes`, and note-owning FPCs need keys registered on the PXE | — | — |
| U5 | **oxide: authwit check in the token exit path** (in the works) — withdraw sponsorship stays off the whitelist until it lands | oxide | Acceptance test: exit with foreign `from` reverts |
| U6 | **oxide: `NameClaimConsumed` event** on the Registry ([10 §4](./10-fpc-eligibility.md#4-recoverability-first-principles--public-l1-no-stored-data)) — gates nothing (calldata-decode fallback) but needed before the first post-launch rollup migration | oxide | Ask filed; interim path documented |
| U7 | iOS **Simulator PRF support** (whether the simulated authenticator returns PRF output) — determines how much of the parity matrix runs device-free | pre-P5 | 10-minute empirical check |
| U8 | Chromium virtual-authenticator `hasPrf` behavior in CI (assumed per CDP docs) | P1 CI setup | First Playwright fixture run |
| U9 | `wallet.zk.money` in `auth.zk.money` related-origins + AASA/DNS (~24h CDN lag) | ops ask, filed | Verify with a cross-origin ceremony once live |
| U10 | **oxide: import `SpongeBlob`/`Poseidon2Sponge` from `@aztec/blob-lib/types`** (pure subpath) instead of the root barrel in `oxide-lib/types.ts` + `oxide-client/produce_ancestor_effects_hints.ts` — the barrel's `blob.js` top-level-imports the native KZG addon, forcing a shim in EVERY client bundle (web: `src/shims/node-eth-kzg.ts`; mobile: the Metro `crate-crypto-node-eth-kzg-mock`). One-line ask; both shims delete once it lands | oxide | Ask to file; traced 2026-07-20 |

## 4. Repository structure (as built)

```
packages/web-wallet/
  docs/                      # these documents
  src/
    App.tsx                  # provider composition + PXE boot shell
    config/env.ts            # VITE_* → network/oxide profile (fail-fast)
    platform/
      auth/                  # WebAlphaAuthService, passkeyCeremony, pubkeyRecovery, identity map
      storage/               # WebStorageAdapter, WebCryptoProvider
      contracts/             # BrowserContractServiceStorage
    shims/node-eth-kzg.ts    # browser stub for @aztec/blob-lib's native KZG addon
  test/                      # vitest unit + parity tests (29)
  vite.config.ts             # Vite 8 minimal (headers + measured polyfills)
```

Planned additions (P3/P4): `src/features/*`, `components/ui/`, `design-tokens/`, `e2e/`
(Playwright), OPFS store under `platform/storage/`. Layering rule: anything two surfaces need
moves down (`mskPrf` precedent); new FPC TS helpers go in the sdk.
