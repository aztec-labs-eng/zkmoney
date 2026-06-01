# Handover — finish the obsidionFPC dev redeploy (revert assertedToken in the registry)

**Date:** 2026-06-01
**Branch:** `chore/dockerfile-yarn-forge-vendor`
**Why this doc:** the laptop that did the work has AWS creds for the *wrong* account
(`940482408566`), so it can't touch the dev address-registry S3/CloudFront. This laptop
has the **dev account** creds. There is exactly **one action left** (below).

---

## TL;DR — the one thing to do here

Revert the `assertedToken` (and `USDC`) entries in the live dev registry back to the
**oxide-team's asserted token** address. Everything else is already correct.

- **Set** `0.0.1.assertedToken.address.testnet` **and** `0.0.1.USDC.address.testnet`
  → `0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517`
  (and set their `artifactHash` back to `""`).
- **Leave everything else as-is** (`obsidionFPC`, `adminAccount`, `emailRegistry`, `sponsorFPC`, `l1Addresses`).

Infra:
- S3 bucket: `obsidion-address-registry-dev`
- CloudFront distribution: `EDFB5DMI795OI`
- Public URL: `https://addresses.dev.zk.money/addresses/0.0.1.json` (+ `latest.json` = `{"version":"0.0.1"}`)

First confirm you're on the right account (should **not** be `940482408566`):

```bash
aws sts get-caller-identity
```

---

## Commands

```bash
# 1. pull the current registry
aws s3 cp s3://obsidion-address-registry-dev/addresses/0.0.1.json ./reg.json

# 2. edit ./reg.json:
#    0.0.1.assertedToken.address.testnet -> 0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517
#    0.0.1.assertedToken.artifactHash    -> ""
#    0.0.1.USDC.address.testnet          -> 0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517
#    0.0.1.USDC.artifactHash             -> ""
#    (do NOT change obsidionFPC, adminAccount, emailRegistry, sponsorFPC, l1Addresses)

# 3. re-upload (same headers the deploy workflow uses)
aws s3 cp ./reg.json s3://obsidion-address-registry-dev/addresses/0.0.1.json \
  --content-type application/json --cache-control "public,max-age=31536000,immutable"

# 4. invalidate the edge cache (version files are immutable-cached, so this is REQUIRED)
aws cloudfront create-invalidation --distribution-id EDFB5DMI795OI --paths "/addresses/0.0.1.json"
```

### Verify (wait ~30–60s for the invalidation)

```bash
curl -s https://addresses.dev.zk.money/addresses/0.0.1.json
```

Expected after the edit:
- `assertedToken.address.testnet` = `0x0c633683…820e7517`  ← reverted
- `USDC.address.testnet`          = `0x0c633683…820e7517`  ← reverted
- `obsidionFPC.address.testnet`   = `0x26e71fab916963de630bf86a8d461b906244d20bee15b0fe731128e57f7da17d`  ← keep
- `adminAccount.address.testnet`  = `0x1d89857f7b201ff24699f0f559aad2c1a9cf7915f21acc362bf274e2befbc213`  ← keep

---

## Target registry state (full)

| key            | testnet address | note |
|----------------|-----------------|------|
| `obsidionFPC`  | `0x26e71fab916963de630bf86a8d461b906244d20bee15b0fe731128e57f7da17d` | **new, keep** — class `0x0471b3ba…`, matches the app |
| `assertedToken`| `0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517` | **revert to this** (oxide's token); `artifactHash` → `""` |
| `USDC`         | `0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517` | **revert to this**; `artifactHash` → `""` (obsolete/vestigial under oxide) |
| `adminAccount` | `0x1d89857f7b201ff24699f0f559aad2c1a9cf7915f21acc362bf274e2befbc213` | keep (matches the key the deploy/FPCManager use) |
| `emailRegistry`| `0x0647a30e900e46490da5a6b09336edb7dd9ab129d9bd7964875798cc17843241` | keep (on-chain untouched) |
| `sponsorFPC`   | `0x0076525ad675835a0b4a4e405a7baa3ddc034247b1cde9c6222a9c47b1e5ac6b` | keep (unchanged) |
| `l1Addresses`  | token `0x163a94b6…`, portal `0xd0f9d0c2…`, factory `0x2c5eabc1…` | keep (obsolete under oxide; ignore) |

---

## Background — what happened and why

**Goal:** get the mobile app working against the dev tier for a TestFlight smoke test.

**The bug:** on launch the app failed to register `obsidionFPC`:
`Artifact does not match expected class id (computed 0x0471b3ba… but instance refers to 0x09026c03…)`.

**Root cause:** PR #300 "fix: new fpc" (raised `MAX_DAILY_TX` 20 → 1000) changed the
`obsidion_fpc` artifact, but the **dev contracts were never redeployed** after it. Dev was
still running the pre-#300 instance (`0x1d4684…`, class `0x09026c03…`), while the app bundles
the new artifact (class `0x0471b3ba…`). Verified by computing both hashes locally with Aztec's
`getContractClassFromArtifact` — `sponsor_fpc` matched the registry exactly (control), only
`obsidion_fpc` differed. (Note: this was **not** a toolchain/`aztec --version` issue — the new
and old toolchains both produce `0x0471b3ba…` for this contract.)

**The fix we ran:** triggered the **Deploy contracts (dev)** workflow on
`chore/dockerfile-yarn-forge-vendor` with `version=0.0.1`, `includes=obsidionFPC`, `force=true`.
Two pre-existing gaps in `deploy-contracts-dev.yml` had to be fixed first (it had never run
since the oxide merge):

- `317e8d1ec` — init the private `vendor/oxide` submodule (compile was failing on `asserted_token_contract`).
- `566660401` — `corepack enable` (vendored `yarn@4.5.2` install failed under the runner's global yarn).

Result: `obsidionFPC` redeployed at `0x26e71fab…7da17d`, class `0x0471b3ba…` — **matches the app.** ✅

**The collateral (why this revert is needed):** `--force` is global, and the workflow always
passes `--tokens USDC`, so `deploy.ts` Step F (which gates on `forceRedeploy`, *not* on
`--includes`) also redeployed `assertedToken` + `USDC` to fresh addresses and rewrote the
`adminAccount` metadata field. Under the oxide integration the wallet must use the **oxide
team's** asserted token (`0x0c6336…`), **not** our freshly-deployed one — so we revert it.
`USDC`/L2-bridge/L1 are obsolete under oxide and left vestigial.

---

## What is NOT needed (so you don't over-correct)

- **No emailRegistry redeploy for this episode.** We never touched `emailRegistry` on-chain —
  it behaves exactly as before. The admin identity is derived from `ADMIN_SECRET_KEY`, not from
  the registry `adminAccount` field, so reverting that field would be cosmetic. (Separate,
  pre-existing note: `emailRegistry`'s on-chain admin is `0x29244…` while the current
  `ADMIN_SECRET_KEY` resolves to `0x1d8985…`; that only blocks admin *writes* like JWK updates,
  and only matters if the smoke test needs them. Out of scope here.)
- **No L1 / bridge fix.** Faucet/Add-Funds is gone; the stale L1↔L2 portal binding is on
  obsolete infra the oxide app doesn't use.
- **No rollback of `obsidionFPC` or `adminAccount`.** Those are correct as deployed.

---

## Deferred follow-ups (separate workstream — not for this handover)

Redesign `deploy.ts` + `deploy-contracts-dev.yml` so this can't recur:
- Stop deploying `USDC`, the L2 token-bridge, and L1 token/portal/factory (oxide owns these).
- Nuke `USDC` + `bridge` from the registry; keep `assertedToken`.
- Have the deploy discover the **current oxide-supported asserted token** address and write it.
- Make `--tokens` opt-in in the workflow (remove the hardcoded `--tokens USDC`) and/or make
  `--force` per-contract, so a targeted redeploy can't churn the token/bridge again.

After the revert above lands, the app should register `obsidionFPC` (`0x26e71f…`) and the
oxide `assertedToken` (`0x0c6336…`) cleanly → proceed with the TestFlight smoke test.
