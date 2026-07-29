---
title: Test plan — full flow locally, then flip to testnet
---

# Test plan — full flow locally, then flip to testnet

**Principle:** one app, one test suite, two targets. The web wallet reads its network + oxide
manifest profile from `VITE_*` env (mirroring mobile's `EXPO_PUBLIC_OXIDE_ENV` selector and
reusing `extractOxideEnvTuple`), so "local vs testnet" is a profile flip, never a code path.
Every flow must be drivable end-to-end on the sandbox first; testnet runs the same suite minus
the pieces that are oxide-hosted-only.

## 1. Local stack (sandbox)

Bring-up: **`pnpm sandbox:up` from `packages/web-wallet/` (`scripts/dev-env/sandbox-up.sh`, shared with mobile)** — idempotent, wraps
`start-servers-sandbox.sh` and adds the pieces the mobile launcher assumes pre-existing: anvil
with the P256 precompile (`--odyssey` on foundry ≤1.3, `--hardfork osaka` on newer anvils — the
CI probe vector is asserted), the `@oxide/noir-contracts.js` materialization (contract compile +
codegen via the repo's `@aztec/builder` + tsc — `deploySandboxOxide.ts` imports its `dest/` by
path), an auto-generated Fr-valid `ADMIN_SECRET_KEY` in `packages/backend/.env`, and the obsidion
`run:deploy -n sandbox` with `USE_HARDCODED_ARTIFACT=true` (a fresh sandbox has no artifact
source otherwise) plus sponsorFPC fee-juice funding whenever the deploy yields a fresh FPC (a new
sponsorFPC starts at zero, and everything paying through it fails "Insufficient fee payer
balance"). It also detects a wiped chain under a surviving `sandbox.json` (no code at the
manifest's Registry → remove the manifest so the oxide stack redeploys) — the launcher alone
would skip the deploy and leave every service pointing at dead contracts. Verified end-to-end on
a cold machine (post-crash) 2026-07-20. `pnpm test:e2e:smoke` (Playwright, `e2e/smoke.spec.ts`)
then asserts that `/` with a seeded identity boots the PXE to the wallet home ("Total balance")
with zero console errors, that `/` without an identity redirects to `/claim`, and that
`/claim/:handle` renders without the PXE gate. The manual sequence it encodes:

1. `aztec start --local-network` (30–45s; probe `node_getNodeInfo`).
2. `pnpm oxide:sandbox:deploy` — deploys the local oxide stack, writes `sandbox.json`
   (served by address-registry at `/oxide/sandbox.json`).
3. Services: `address-registry` (8082), `account-service` (5060, `IS_TEST_MODE=true` — the gate
   accepts the web attestation stub), `mock-oxide-tee` (5071) + `registerSandboxEnclave.ts`,
   `resolver-service`, `oxide-relayer` (deposits mode). FPC deploy/funding happens in the deploy
   step above, not in a service.
4. X session: on sandbox `accountServiceTestMode` defaults true, the gate is a pass-through, and
   `signInWithX` adopts the typed handle (unique synthetic tags for e2e); the real `/xauth` OAuth
   layer ([01 §3](./01-x-signup.md#3-the-decided-web-flow)) is exercised off-sandbox.
5. Funding: `pnpm oxide:sandbox:fund-sipa` mints TestERC20 to a SIPA address — this is how tests
   get L2 balance (the full deposit rail exercised, not mocked).
6. Web wallet: `pnpm dev` — the `VITE_NETWORK`/`VITE_NODE_URL`/`VITE_REGISTRY_URL` defaults
   (`src/config/env.ts`) already point at the local stack (COOP/COEP headers on the dev server;
   localhost is a secure context, so WebAuthn works with `rpId=localhost` — see §4 for why that's
   OK locally).

Exit criterion for "the whole thing locally": one Playwright run that creates an account, claims
a tag through the stub attestation rail, receives a funded SIPA deposit, sees the balance, sends a
sponsored transfer, and creates + decodes a paylink — against this stack, in CI.

## 2. Unit (Vitest)

- **Golden vectors are the load-bearing tests.** Pin: `MSK_PRF_SALT` (= SHA-256 of the frozen
  label), `contextualize` output `K(C)`, PRF-bytes → `Fr.fromBufferReduce` → address for a fixed
  fake `CredRandom`, and the address-derivation tuple (artifact class id, `salt=Fr(1)`, zero
  init/deployer). Any drift here is a lost-funds bug, so the vectors live beside the shared
  `mskPrf` module in sdk and are asserted by web AND mobile suites (same cross-surface discipline
  as the existing preimage-parity tests).
- Codecs (paylink/request inline), stores over an in-memory adapter, `CryptoProvider`
  encrypt/decrypt round-trip, config/profile parsing (reject unknown env, zero addresses).

## 3. Component (Storybook + testing-library)

Token-styled `components/ui` primitives and feature screens with mocked hooks. Playwright
screenshot pass per story = the visual-regression gate the designer reviews
([impl plan §6](./07-implementation-plan.md#2-remaining-path-ordered-each-item-has-an-acceptance-criterion)).

## 4. E2E (Playwright + virtual authenticator)

- Chromium's CDP virtual authenticator (`WebAuthn.addVirtualAuthenticator` with `hasPrf: true`,
  `hasResidentKey: true`, `hasUserVerification: true`, `automaticPresenceSimulation`) gives us
  headless passkeys **with PRF** — no biometric prompts in CI. Wrap it in a fixture; every e2e
  spec gets a fresh authenticator.
- Locally/CI the RP is `localhost` (`VITE_PASSKEY_RP_ID` override). That does NOT test
  cross-surface parity — it tests flow correctness and *internal* consistency (create → wipe →
  recover derives the same address from the same virtual credential, exercising the PRF path
  end-to-end). Parity with iOS is §6's job.
- Suite: onboarding happy path; handle-taken retry; recover-existing-account; sponsored transfer
  (assert the FPC paid — fee payer in the tx receipt); non-whitelisted call refused; paylink
  create → link decode → (claim, once claim UI exists); SIPA deposit appears after
  `fund-sipa`; wipe-wallet reset.
- Failure drills (sandbox-only): kill `oxide-relayer` mid-deposit (record stays `sweeping`, UI
  shows non-terminal state); account-service down during claim (retry works, no double-claim —
  the rail is idempotent); reload mid-proving.

## 5. Testnet

Same suite, `VITE_OXIDE_ENV` pointing at the deployed testnet profile (staging manifest,
`account.staging.zk.money`, oxide-hosted relayer/resolver/enclave). Differences:

- **Prereq:** the new account class + FPC entrypoint are deployed to testnet and registered in
  address-registry ([impl plan §5](./07-implementation-plan.md#2-remaining-path-ordered-each-item-has-an-acceptance-criterion)).
- Deposits come from `web-faucet` → SIPA resolve → real sweep (minutes, not seconds) — the smoke
  suite polls with generous timeouts and runs nightly, not per-PR.
- The attestation server runs in its staging deployment with a test X app; one dedicated test
  X account per CI run slot (handles are first-come-first-served — namespace test tags, e.g.
  `e2e-<runid>`, to avoid burning real handles).
- What testnet adds that sandbox can't: real Nitro attestation verification, real CCIP gateway +
  CORS behavior, real proving latencies over WAN, CloudFront header forwarding on
  account-service.
- Keep a small always-green **smoke** subset (resolve tag, read balance, one sponsored transfer,
  one paylink create) as the deploy gate; the full nightly is allowed to be slow.

## 6. Cross-surface parity QA (manual matrix, real devices)

The one thing no CI covers: the same *real* synced passkey on both surfaces. Reuse the prf-compat
methodology (it exists for exactly this):

| Row | Create | Recover | Expect |
| --- | --- | --- | --- |
| iCloud | iOS dev build | web (Safari + Chrome, macOS) | same address |
| iCloud reverse | web | iOS dev build | same address |
| GPM | iOS (GPM default) | Chrome (signed-in) | same address (via ctx slot) |
| YubiKey 5 | iOS 26.4+ | web via USB/NFC | same address |
| Divergence drill | iCloud on macOS 26.0–26.3 | local derive | verify-before-commit blocks; QR path offered |

Run once per release candidate + whenever a provider ships changes. Results logged like
prf-compat's tester rows.

## 7. CI wiring

`ci-web-wallet.yml`: lint/typecheck → unit → build (with COOP/COEP preview) → Playwright e2e
against the sandbox stack (compose the §1 bring-up; cache the aztec images) → Storybook
screenshot diff. Contract spikes extend the existing contracts/sdk sandbox CI rather than a new
harness. Document the workflow in DESIGN.md §4.3 when it lands.
