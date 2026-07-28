---
title: web-wallet — launch-campaign browser wallet
---

# web-wallet — launch-campaign browser wallet

The zk.money **web wallet** for the launch campaign: users claim their X handle as their
username, see their private L2 balances, and generate payment links. The package currently holds
the scaffold, browser platform seams, and the design docs; the build order is the
[implementation roadmap](./docs/07-implementation-plan.md).

## Run it locally

```shell
pnpm sandbox:up      # full local stack: anvil (P256) → aztec → oxide + obsidion deploys → services
pnpm dev             # app on http://localhost:5173 (VITE_* defaults point at the local stack)
pnpm test:e2e:smoke  # headless assertion: PXE boots clean, gate + claim landing render
pnpm sandbox:down    # stop everything; --wipe also drops per-sandbox state for a cold restart
```

`sandbox:up` is idempotent — it completes a partially-up stack, detects a wiped chain under a
surviving `sandbox.json`, and never restarts a healthy anvil/aztec. Details and the manual
sequence it encodes: [test plan §1](./docs/08-test-plan.md#1-local-stack-sandbox). Logs land in
`/tmp/webwallet-sandbox-logs/`.

## Pointing it at another network

Every network-dependent value resolves in `src/config/env.ts`, so switching targets is env-only.
`VITE_NETWORK` picks the L1 chain id and the oxide profile; everything else overrides a default.

| Var | Default | Notes |
| --- | --- | --- |
| `VITE_NETWORK` | `sandbox` | `sandbox` \| `testnet` \| `mainnet`; unknown values throw |
| `VITE_NODE_URL` | `http://localhost:8080` | Aztec node |
| `VITE_L1_RPC_URL` | `http://localhost:8545` | Sepolia RPC for testnet |
| `VITE_REGISTRY_URL` | `http://localhost:8082` | address-registry base (`/addresses/*`, `/oxide/sandbox.json`) |
| `VITE_ADDRESS_REGISTRY_URL` | `<registry>/addresses/latest.json` | the pointer ContractService resolves |
| `VITE_OXIDE_MANIFEST_URL` / `_VERSION` / `_EXPECTED_GIT_SHA` | per-network profile | overrides the resolved oxide profile |
| `VITE_ACCOUNT_SERVICE_URL` | `/svc/account` | vite proxy; 5060 is a browser-restricted port |
| `VITE_ACCOUNT_SERVICE_TEST_MODE` | `true` | `false` switches onboarding to real X sign-in (below); `true` keeps the synthetic keyId a test-mode service accepts |

### X sign-in

With `VITE_ACCOUNT_SERVICE_TEST_MODE=false`, onboarding gates account-service on an X session instead
of the App Attest a browser cannot produce. It needs an account-service that mints them — set
`ENABLED_SERVICES=…,xauth`, `OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS=app-attest,x-session` and the
`OXIDE_ACCOUNT_X_{CLIENT_ID,CLIENT_SECRET,REDIRECT_URI}` trio there. The redirect URI must be this
app's `/auth/x/callback`, registered byte-identically on the X app, or the code exchange is refused.

Sign-in happens once, in a popup, and the session is dropped when onboarding finishes — nothing is
persisted, so the wallet never carries a live link to a social account. Allow popups on the origin.
| `VITE_ENCLAVE_URL` | `/svc/enclave` | empty dials the manifest's `enclaveUrl` directly |
| `VITE_PROVER_ENABLED` | `true` | `false` only where the sequencer accepts unproven txs |

Testnet additionally needs ClaimFPC deployed and recorded under `claimFpc` in the registry —
sponsored onboarding and the paylink rail both fail closed without it.

## Product shape

- **Claim X tag** → a name on oxide's L1 `Registry`, gasless via account-service; the X OAuth
  session gates the existing domain-owner `NameClaim` signature ([01](./docs/01-x-signup.md)).
- **Account** → same `ObsidionAccountAlpha` accounts as mobile; the MSK derives from the
  passkey's WebAuthn PRF, so browser and iOS produce the same address from the same synced
  passkey ([03](./docs/03-passkeys-prf.md)).
- **Balances / sends / receives** → full PXE in the browser (WASM proving), oxide token + TEE
  co-signing + SIPA deposits ([02](./docs/02-sipa-oxide.md)).
- **Gasless txs** → `ClaimFPC`, a separate top-of-callstack FPC whose eligibility witness is the
  user's own NameClaim + bootstrap-key binding ([10](./docs/10-fpc-eligibility.md)).

## Documents

| Doc | Kind | Contents |
| --- | --- | --- |
| [07-implementation-plan](./docs/07-implementation-plan.md) | **Roadmap** | Current state, ordered remaining work with acceptance criteria, genuine unknowns (U1–U9), repo structure. **Start here.** |
| [01-x-signup](./docs/01-x-signup.md) | Plan | The decided X-signup flow: session-gated `NameClaim` on the existing account-service rail; what exists vs what to build. |
| [02-sipa-oxide](./docs/02-sipa-oxide.md) | Reference | SIPA deposits, ENS-CCIP resolution, TEE co-signing, prod-vs-sandbox, browser integration checklist. |
| [03-passkeys-prf](./docs/03-passkeys-prf.md) | Reference + checklist | PRF→MSK derivation, browser replication checklist, cross-surface parity rules, risks. |
| [04-account-authwit](./docs/04-account-authwit.md) | Design (Noir done) | Batch authwit model + `authorize_intents`; SDK side is roadmap P1. |
| [05-fpc-sponsorship](./docs/05-fpc-sponsorship.md) | Reference | Existing fee systems (ObsidionFPC/App-Attest), aztec-kit TS reference for P1, why ClaimFPC has no shared state. |
| [06-code-reuse](./docs/06-code-reuse.md) | Reference | Reuse inventory: what's browser-safe, what was ported, what gaps remain. |
| [08-test-plan](./docs/08-test-plan.md) | Plan | Full flow locally on sandbox (Playwright + virtual authenticator), testnet profile flip, device parity matrix. |
| [09-v5-migration](./docs/09-v5-migration.md) | Plan | Develop on v4.3.0, release on v5; drift inventory; v5-shaped-code rules; standing spike branch. |
| [10-fpc-eligibility](./docs/10-fpc-eligibility.md) | **Design** | `ClaimFPC`: NameClaim + bootstrap-binding eligibility, typed whitelist, multi-call dispatch, flow coverage, migration recoverability. |

## Decisions (settled)

1. **X handle proof:** server verifies the X OAuth token and gates the existing domain-owner
   `NameClaim` signature — the only authority-signed artifact; its semantics stay identity-only.
2. **Sponsorship:** `ClaimFPC` as tx entrypoint (callstack control = the griefing defense; a
   nested fee entrypoint was rejected — it can't constrain what it pays for). Eligibility =
   NameClaim + user bootstrap-key L2 binding; zero backend changes; migration-recoverable from
   the master secret + public L1.
3. **Aztec version:** develop on v4.3.0 now; **release ships on v5** (flip = release gate; all
   new code v5-shaped; no account upgrade path — the authwit/ClaimFPC class event lands with the
   flip).
4. **Web origin:** `wallet.zk.money` (related-origins/AASA asks filed; PRF device-parity testing
   deferred — software parity runs in CI).
5. **Stack:** React + Vite 8 (minimal config, measured polyfills), Tailwind v4 + Figma token
   pipeline, OPFS-sqlite storage (v5-native), memory-only MSK.

## External dependencies (tracked in roadmap §3)

oxide: exit-path authwit check (U5), Registry `NameClaimConsumed` event (U6), v5 roll timing.
Ops: related-origins/AASA for `wallet.zk.money` (U9), X OAuth credentials, backend X-session
layer (account-service team).
