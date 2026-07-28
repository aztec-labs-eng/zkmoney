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
