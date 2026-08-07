---
title: Sandbox e2e — blockers, upstream touches, and follow-ups
---

# Sandbox e2e — blockers, upstream touches, and follow-ups

Ledger of everything the real-components onboarding e2e (passkey → gasless L1 claim → ClaimFPC
sponsored setup with in-browser proving, [test plan §1/§4](./08-test-plan.md#1-local-stack-sandbox))
required beyond `packages/web-wallet`: modifications to shared/upstream code, environmental
blockers, and the follow-ups that keep the monorepo coherent. Policy: shared-code touches are a last
resort, each one is recorded here with its "why", and anything marked _converge_ should be folded
into its canonical home rather than accreting.

## 1. What the e2e exercises (and the one stub)

Real: WebAuthn PRF passkey (CDP virtual authenticator), MSK→address derivation, in-browser PXE,
account-service `deploy → domain/sign → sponsor → bundle` (IS_TEST_MODE), L1 `userSignup` on the
local oxide Registry, `ClaimFPC.subscribe_with_name_claim` carrying the account's
`entrypoint_setup_intents_only`, WASM proving, sandbox mining. Stubbed: the X session — on sandbox
`accountServiceTestMode` makes the gate a pass-through, so the landing screen takes a typed handle
and `signInWithX` adopts it (the real `/xauth` OAuth layer,
[01 §3](./01-x-signup.md#3-the-decided-web-flow), is exercised off-sandbox).

## 2. Shared-code modifications (the ledger)

| Where                                                                                                       | What                                                                                                                                                                                                                                                                                                                                                                                                              | Why                                                                                                                                                                                      | Status                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `front-core/src/oxide/`                                                                                     | Claim rail moved from `wallet-mobile/src/platform/{oxide,accountService}` (registration orchestration, account-service client with injected assertion seam, key derivation, deps builders); registration result now also returns the claim artifacts (ClaimFPC eligibility needs `nonce`/`deadline`/`signature`); `OxideL1Reader` gained `getUser(registry, account)` for passkey-first recovery's reverse lookup | The web needed it and the layering rule says shared code moves down ([07 §4](./07-implementation-plan.md#4-repository-structure-as-built))                                               | **converge**: mobile still runs its own copies — port mobile imports to `@obsidion/front-core` and delete the copies                                                                                                                                                                                                          |
| `front-core` `InitializePXEOptions.proverEnabled`                                                           | Per-network prover default became overridable; web passes `true` on sandbox                                                                                                                                                                                                                                                                                                                                       | Real browser proving on sandbox; retires the stale "browsers can't prove" guard ([06 §2](./06-code-reuse.md#2-reuse-table))                                                              | done; mobile unaffected (defaults)                                                                                                                                                                                                                                                                                            |
| `start-servers-sandbox.sh`                                                                                  | Creates the `account_service` DB + runs its migrations                                                                                                                                                                                                                                                                                                                                                            | `/domain/sign` 503s "claim ledger unavailable" without the Postgres ledger — the sandbox launcher only provisioned email-registry                                                        | done                                                                                                                                                                                                                                                                                                                          |
| `oxide-relayer/run.sh`                                                                                      | `DEPLOYMENT_TAG` derived from the live manifest's `l2Token`, not the manifest filename                                                                                                                                                                                                                                                                                                                            | `sandbox.json` names one sqlite forever, so a chain wipe + redeploy tripped the relayer's "state database deployment mismatch" guard                                                     | done                                                                                                                                                                                                                                                                                                                          |
| `claimFpc` in `run:deploy` (+ `backend/src/claimFpcConfig.ts`)                                              | Deploys + funds ClaimFPC with REAL constants (Registry EIP-712 domain, factory CREATE2 params from L1, the domain-owner pubkey), records `claimFpc` into `deployed-contracts.json`                                                                                                                                                                                                                                | the sdk e2e deploys its own with synthetic constants                                                                                                                                     | folded into `FPCManager`/`run:deploy`; `pnpm sandbox:deploy-claim-fpc` is now `run:deploy -n sandbox --includes claimFpc` ([10](./10-fpc-eligibility.md))                                                                                                                                                                     |
| `vendor/oxide` residue                                                                                      | `noir-contracts.js` materialized (contract compile + codegen via the repo's `@aztec/builder` symlinked into vendor `node_modules`, tsc)                                                                                                                                                                                                                                                                           | `deploySandboxOxide.ts` imports its `dest/` by path; `build-oxide-tee.mjs` deliberately skips this generated package                                                                     | untracked residue, scripted in `sandbox-up.sh`; **converge**: move the materialization into `scripts/build-oxide-tee.mjs` next to the rest of the vendor build                                                                                                                                                                |
| `contracts` `paylink_direct.claim(recipient)` + `@obsidion/core` class-id pin + `PaylinkDirectClaimService` | Claim takes the payout target explicitly AND is authorized by the recipient (msg_sender != recipient consumes the recipient's authwit — the token-gate idiom); pin + claim service updated; the sdk ClaimFPC e2e claims the sponsored link back SPONSORED with the recipient authwit riding `authorize_intents` (`defaultUses` bumped)                                                                            | A sponsored claim (msg_sender = FPC) would have paid the FPC — the explicit recipient makes `claim` whitelistable, and the authwit stops a foreign callstack from redirecting the payout | done; documented in DESIGN.md §2.2.3. PaylinkEmail.claim has the same treatment (recipient + authwit; the zkJWT proof binds to the recipient) and is whitelisted with its own budget — the extra `assert_valid` public call gets its own measured AVM residual. GOTCHA: the claim's `authorize_intents` set must be NON-empty — the empty set's intents-hash slot is a constant already initialized by onboarding's setup-only batch ("Existing nullifier") |
| `sdk` `claimSponsoredPaylink` email flavor + gas inventory, `front-core` `zkjwt-store` derived-key domain | Sponsored claim covers `paylinkEmail` (claimer-bound zkJWT proof via `options.zkProof`); `mPaylinkEmailClaim` budget from the email flavor's measured bare tx (3 public calls); new AES-GCM key domain for the web proof cache | The browser email claim needs the shared rail to carry the proof, and `ZkJwtStorage` refuses plaintext storage | done; DESIGN.md §2.2.3 |
| ClaimFPC whitelist                                                                                          | `PaylinkDirect.claim` added `ByClass`; `--force` redeploys past the idempotency check (the whitelist is deploy-time immutable, so any whitelisted class/selector change needs it)                                                                                                                                                                                                                                 | Sponsored claiming                                                                                                                                                                       | done                                                                                                                                                                                                                                                                                                                          |
| `packages/backend/scripts/fundSandboxAssertedDeposit.ts` (+ `sandbox:fund-asserted`)                        | L1 portal deposit addressed to an L2 account; prints the `DEPOSIT_PARAMS` the wallet redeems via the free `store_deposit` utility sim                                                                                                                                                                                                                                                                             | Funds the real (oxide/asserted) token for browser e2e — AssertedToken has no mint (supply enters via the L1 bridge only)                                                                 | done; the paylink e2e invokes the script directly with tsx                                                                                                                                                                                                                                                                    |
| `deployed-contracts.json`                                                                                   | Gains a `claimFpc` entry with sandbox addresses                                                                                                                                                                                                                                                                                                                                                                   | Address distribution to the app via address-registry                                                                                                                                     | per-sandbox output — do not commit the sandbox slots                                                                                                                                                                                                                                                                          |

## 3. Blockers hit (and their resolutions)

- **Browsers block port 5060** (`net::ERR_UNSAFE_PORT` — SIP is on the restricted list in Chromium
  AND Firefox). curl works, every browser refuses, so account-service is unreachable from any web
  page. Resolution: same-origin Vite proxy (`/svc/account`, `vite.config.ts`). Production must front
  account-service behind the app origin or a safe port; consider moving the dev default off 5060
  repo-wide.
- **The claim ledger needs Postgres**: `account_service` DB existed but had never been migrated —
  every `/domain/sign` 503'd. Now provisioned by the launcher.
- **`/addresses/latest.json` is a version pointer**, not the address document — clients fetch
  `/addresses/<version>.json` and read `[version].<contract>.address.<network>`. The gateway does
  this by hand; once `claimFpc` becomes a `ContractName` in `@obsidion/core`, resolution should go
  through `ContractService` like every other contract (deliberate follow-up — core types ripple into
  mobile).
- **Boot-time `TransactionInactiveError`** (IndexedDB `openCursor` on an inactive transaction)
  inside `@aztec/kv-store`'s lazy IndexedDB during `registerUserAccount` — RESOLVED by injecting the
  OPFS-sqlite store (`src/platform/storage/createPxeStore.ts`, rollup-scoped) via
  `initializePXE({ store })`, the same seam mobile uses; this is the store the roadmap always
  intended ([06 §4](./06-code-reuse.md#4-patterns-to-lift-from-the-reference-repos)). The IndexedDB
  default interleaves cursor awaits and corrupts under WASM main-thread load.
- **Dev server vs. `preview` for long flows.** Vite's dep optimizer discovers the WASM worker
  packages only when a worker first loads — mid-flow — and re-optimizing sweeps the already-served
  chunk hashes, 404ing the lazy PXE client's dynamic imports (looks identical to the ACVM crash but
  is a loader failure). `optimizeDeps.exclude` breaks CJS interop (`detect-node`) instead, so the
  fix is: **long wallet flows run against `pnpm build && pnpm preview`, never the dev server.** The
  Playwright `webServer` does exactly this. HMR dev is still fine for UI-only work.
- **The ACVM "non-reentrancy" crash is really an init race** — the deepest blocker, presenting three
  ways (crash under proving, a deadlock when first "fixed" with a simulator-level mutex at the wrong
  layer, and loader 404s). A `WASMSimulator.init` that re-runs `initAbi()/initACVM()` on every call
  lets ANY two concurrent PXE operations (scope syncs, sync vs. simulation) re-instantiate the WASM
  under in-flight executions ("closure invoked recursively or after being dropped"). Serializing
  scope syncs only narrows the window;
  [aztec-packages#23681](https://github.com/AztecProtocol/aztec-packages/pull/23681) memoizes the
  init promise and removes the race itself — v5.0.1 ships it upstream, so no local patch is carried.
- **Run the suite against a FRESH sandbox.** Sync work scales with accumulated on-chain state (a day
  of repeated e2e runs piles up accounts/notes/tags), and each e2e claims a new tag.
  `pnpm sandbox:up` (from `packages/web-wallet/`) on a clean anvil/aztec before a full run.
- **Chain time outruns wall clock on the local network** — aztec warps anvil ~2×, so after ~1h of
  uptime every account-service `NameClaim` deadline (wall clock + 3600s) was expired at birth:
  `/domain/sign` succeeds, the bundle passes EntryPoint validation (paymaster `validUntil` was
  already chain-time-derived), then reverts inside the Registry with `Registry__DomainAuthExpired`
  ("sponsored op reverted on-chain", paymaster deposit burned). Fixed in `DomainService`: the
  deadline is stamped from the latest L1 block timestamp whenever the L1 client is configured.
- **An etched EntryPoint needs its `SenderCreator` patched too.** The sandbox deploys the EntryPoint
  normally and copies its runtime to the canonical address the account pins, but `SenderCreator` —
  the contract the EntryPoint delegates `initCode` to — is a separate deploy holding the EntryPoint
  address as a constructor immutable. Copy only the EntryPoint and that immutable still names the
  original deploy, so `handleOps` reverts `AA97 should call from EntryPoint` for any op carrying
  `initCode` (onboarding shows "bundling failed (op validation rejected)" and never leaves the
  passkey screen). `deploySandboxOxide.ts` rewrites the immutable in the `SenderCreator` runtime.
  Only ops that deploy their own account hit this, so it stays invisible until one does.
- **Chromium's virtual authenticator PRF works** (`hasPrf: true` returns PRF output on create) —
  roadmap U8 is RESOLVED; headless passkeys with real key derivation run in CI.
- **Vite optimizer noise**: adding a dependency mid-session invalidates the optimizer cache ("chunks
  do not exist" errors) — clear `node_modules/.vite` and restart after dependency changes.
- **Stale sdk-test PXE stores masquerade as reorgs.** The sdk integration tests persist PXE data in
  `packages/sdk/pxe-<rollupAddress>/`, and the rollup address is DETERMINISTIC on sandbox L1 deploys
  — so after a chain wipe the same directory is reused and every test fails in setup with "Block
  hash … not found … possibly a reorg has occurred" (an identical hash across "different" chains is
  the tell). `sandbox-down.sh --wipe` now removes them.

## 4. Known-incomplete (deliberate, next slices)

- ~~Web paylinks on the sandbox e2e token~~ **Web paylinks run on the REAL (oxide/asserted) token,
  green in the browser e2e**: both legs go through the shared `PaylinkService` (sdk), which builds
  them with `buildSponsoredTeeOperation` (staged single-sim finalizer over ClaimFPC NO_FROM payloads
  — batch `[authorize_intents, op, publish_da]` within the FPC's `MAX_SPONSORED_CALLS` budget); the
  web glue is `features/paylink/sponsoredPaylink.ts`. The TEE co-signer is the sandbox mock enclave
  via `loadTeeSigner` on the same-origin `/svc/enclave` proxy (the tee-proxy's RPC lives at
  `POST /rpc`; `sandbox-up.sh` launches with `--with-enclave` by default), and funding rides the
  bridge's stored-unclaimed-deposit rail: `pnpm sandbox:fund-asserted <l2addr> <wei>` (from
  `packages/backend/`; the paylink e2e runs the script directly with tsx) does the L1 portal deposit
  and prints `DEPOSIT_PARAMS`, the gateway redeems them from `webwallet.pendingDeposits` with the
  free `store_deposit` utility sim, and the paylink deposit claims them lazily IN the same sponsored
  tx. The note-discovery blocker's ROOT CAUSE was `ObsidionWallet.sendTx`'s NO_FROM early-return
  silently dropping the staged `finalize` (the PREPARATORY payload — DA-less — mined, every minted
  note undiscoverable); NO_FROM is now FIRST-CLASS in the main pipeline
  (`simulateTxAssumingSynced` + `buildSendRequest` dispatch to upstream's `DefaultEntrypoint`,
  aztec-kit EmbeddedWallet-style; pending-record persistence skipped — no user fee leg to bump). Two
  artifact traps recorded: `asserted_token_contract-AssertedToken.json` in the workspace targets is
  a STALE shape — the deployed token is the oxide build served by `ContractService` (`assertedToken`
  → `oxide_token_contract-OxideToken.json`, pinned by `EXPECTED_TOKEN_CLASS_ID`) — and any FPC
  whitelist change needs `pnpm run:deploy -n sandbox --includes claimFpc --force`. Also:
  `pxe.registerSender(escrow)` — oxide-token notes discover ONLY via sender tags (the deposit tags
  them sender=escrow), never own-tx tracking, and `registerSender` silently no-ops for own accounts,
  so the call matters on claimant devices.

- ~~Returning-user entry~~ (`/enter`): WIRED, passkey-first and typing-free on capable providers —
  ONE assertion re-derives the MSK and recovers the credential pubkey (signature recovery yields two
  candidates; the one matching the r1 key onboarding installed on-chain — `getAuthKeys` on the
  predicted account — wins; a second assertion over a different payload is the fallback for
  unregistered accounts / rotated keys / RPC failure), the claim is reverse-looked-up on the L1
  Registry via `getUser(predicted OxideAccount)` (ownership is by construction: only this passkey's
  MSK derives that bootstrap key), then the L2 account re-registers and the local records rebuild.
  Naming the claim (the chain stores only the tag's hash): a `?handle=` from the claim link / X
  session names it directly; otherwise the recovered account lands on the typed-confirm step
  (`Account found`), where the tag is entered. Every source is verified client-side against the
  on-chain `nameHash`, so a wrong name only falls through. When oxide's v5 `NameClaim` event lands
  with the raw name (push for that — hash-only doesn't help), logs become another source.
  Wipe-and-recover is part of the onboarding e2e via the virtual authenticator's `ctap2_1` + PRF,
  exercising the confirm step. The L1-Registry check replaces mobile's identity-map candidate
  selection (browser storage is device-local and presumed wiped).
- ~~Paylink screens~~ WIRED for real (DIRECT flavor): ClaimFPC-sponsored creation AND claiming run
  from the browser over the sdk primitives (`buildClaimSponsorPayload` + the inline-fragment codec),
  with the sponsored create/claim/view orchestration in the shared `PaylinkService` (converged with
  mobile) and the web-specific inputs supplied by `features/paylink/sponsoredPaylink.ts`. This rode
  on `PaylinkDirect.claim(recipient)` — the explicit payout target that closed the "sponsored claim
  pays the FPC" gap — plus the `claim` `ByClass` whitelist entry and the refreshed class-id pin in
  `@obsidion/core`. Links are self-contained URL fragments (`/link#…`); status is the escrow note's
  visibility (nullified = claimed). Sandbox funding rides the bridge's stored-unclaimed-deposit rail
  (`sandbox:fund-asserted`, above). `e2e/paylink.spec.ts` covers onboard → fund → sponsored create →
  sponsored claim. PaylinkEmail claiming still pays `msg_sender` and is deliberately NOT
  whitelisted.
- **Email step** is a no-op on sandbox (waitlist backend owns it).
- **Playwright**: the durable harness is now `e2e/*.spec.ts` (`playwright.config.ts` builds + serves
  via `vite preview`, uses system Chromium, adds the PRF virtual authenticator over CDP).
  `pnpm test:e2e` runs smoke + onboarding; the throwaway `scripts/*.mjs` CDP harness was deleted.
  Per [test plan §4](./08-test-plan.md#4-e2e-playwright--virtual-authenticator). Prover-off and
  prover-on both green on sandbox (onboarding ~9s prover-off; prover-on is the U3 measurement).
