---
title: v5 → alpha rebase — conflict research & decision brief
date: 2026-07-07
status: research complete, awaiting decisions
---

# Rebase Decision Brief: `ch/v5PaylinkMigration` → `alpha`

**HEAD** `6f2f70129` · **onto** `alpha` (`da7f4f0`) · **merge-base** `511bc1d4b` · **31 ours / 118 theirs** · **105 conflict files**
_(Note: a `merge/alpha-integration` branch already exists in the repo — check whether someone has started this before you begin.)_

## 1. Verdict

Tractable, but this is **not a mechanical rebase — it's "land on alpha's tree, then re-do the v5 migration as a deliberate pass."** Our branch is a sweeping v4→v5 API bump (applied to merge-base code) plus net-new migration features. Alpha spent 118 v4.3.0 commits **rewriting the exact files we touched** and **deleting three subsystems we still depend on**. Two failure modes dominate, and neither is a diff-resolution chore:

- **Silent v5 regressions.** Where you "take alpha's version", alpha's freshly-written code still calls v4 APIs our sweep migrated at merge-base. Our small v5 diffs land on lines alpha replaced, so they drop out and the v4 calls survive — **no conflict marker fires**, the v5 build just breaks later.
- **Delete-vs-rewrite architecture forks.** Alpha deleted the CREATE2 stealth stack, bridge-relayer, and ens-gateway — all of which our v5 branch rebuilt for v5 and depends on repo-wide.

**Where the pain is:** contracts (highest), l1-bridge, backend, mobile. **Cheap areas:** front-core, CI, coreconfig, oxide.

**The one reassuring pattern:** on the oxide/tee/token/portal surface, our branch and alpha **independently converged** on the same v5-shaped oxide interface, and our vendored v5 oxide already contains alpha's entire oxide tip (fa29149 is a proven ancestor of our pin). That whole cluster resolves to "take alpha's superset."

## 2. Vehicle: squash-then-rebase (not straight rebase, not plain merge)

The v5 sweep is smeared across 31 commits, several messy WIP ("alleged migration?", "start of migration", "more updates", "bump contracts") that re-touch the same hot files. A **straight 31-commit rebase re-litigates the same file conflict on every replayed commit that touched it** — you'd resolve the ObsidionWallet / PaylinkService / paylink `.nr` collisions three or four times, with every intermediate commit non-building so you can't validate until the end.

**Recommendation:** interactive-squash our 31 into ~4 logical commits first → then rebase.
- Each conflicting file conflicts **once** (same economics as a merge).
- Keeps the clean "v5 on top of alpha" linear history that makes the mandatory hand-re-ports reviewable as a single v5 delta.

Logical grouping: (1) v5 bump + API sweep, (2) handshake, (3) paylink-escrow migration _(net-new, cherry-picks clean)_, (4) generation-versioning. Drop the two benchmark/profiling commits if throwaway.

**Fallback:** plain `git merge alpha` also resolves once; acceptable if squashing is politically undesirable, but it buries the v5 delta in a merge commit — worse here because you'll hand-re-port so much and want that delta legible. **Overrule toward straight rebase basically never.**

Regardless of vehicle: budget this as a **fresh v5 migration pass gated by a full CI build** (local typecheck is blocked by the private oxide submodule), not as conflict cleanup.

## 3. Per-area summary

| Area | Risk | Dominant pattern | Resolution |
|---|---|---|---|
| **contracts** | 🔴 Highest | Alpha poured v4 features (FPC Config, per-paylink OIDC + new `oidc_key_registry` contract, SIPA `ONCHAIN_CONSTRAINED`, 6-field note) onto the exact contracts we regenerated for v5 — from **pre-alpha sources**, so every artifact is stale | Take alpha's `.nr` as base, re-apply v5 renames on top, port `config.nr` + `oidc_key_registry` to v5, **DELETE+REGENERATE all artifacts** via `pnpm build-contracts` |
| **l1-bridge** | 🔴 High | Portal API **converged** (easy), but alpha's `feat!` deleted the whole CREATE2 stealth stack we still use → 5 modify/delete + repo-wide consumer breakage | Settle stealth direction FIRST; take alpha's portal-ABI tests; keep our v5 `@aztec` pins + `existingTestToken` |
| **backend** | 🔴 High | 23/27 overlaps are modify/delete in bridge-relayer + ens-gateway (alpha deleted both) → uniformly "accept deletion", then re-port v5 work onto oxide-relayer | Accept deletions; deploy.ts is the one real merge (ULT-79 rewrite carries v4 APIs) |
| **mobile** | 🔴 High | Alpha's v4 rewrites (oxide Registry onboarding w/ TagAttestService deleted, verifyTransferClaims, usePaymentFlow +468/-107, _layout boot) land on our v5-patched lines | Treat `_layout`, `onboarding`, `TokenServiceVerifierAdapter`, `usePaymentFlow` as manual PORTS; take our lockfile + regen |
| **sdk** | 🟠 Mixed | **Convergence** on oxide-v5 (take alpha's superset) + re-port small v5 deltas + 2 architecture adoptions (kind:'claim' retirement, XMTP wire-2.0) | Rebase, take alpha's structure, re-apply v5 deltas |
| **coreconfig** | 🟠 Mixed | Version-bump epicenter; tractable with the right recipe | Keep alpha edits + our additive blocks; **regen pnpm-lock LAST** |
| **front-core** | 🟢 Low mech | Pure `fromString→fromStringUnsafe` rename, orthogonal to alpha's features; real risk is post-rebase v5-vs-v4 consistency of alpha's new paylink features | Take alpha, re-apply one-line rename; accept alpha's test deletions |
| **cli** | 🟠 Gated | 3 files, all gated on the sdk (verifier surface) + backend (ens-gateway) decisions | Resolve upstream first, then follow |
| **ci** | 🟢 Lowest | One `AZTEC_VERSION` bump; alpha owns structural evolution | Take alpha, re-stamp 4 files, `git rm` 2 deleted ENS workflows |
| **oxide** | 🟢 Low | Gitlink; our v5 pin ⊇ alpha's tip | **Always resolve `--ours`** (`--theirs` = catastrophic v5→v4 downgrade) |

## 4. Resolution recipe (ordered)

1. **Squash/reword WIP → ~4 logical commits.**
2. **Commit the intended v5 oxide tip** (`eaa8c24` vs `2212e8f4` — see Uncertainty #10) so the gitlink isn't dirty mid-rebase.
3. **Answer the top uncertainties with the user** — several gate mechanical resolution.
4. **Squash-then-rebase.** For each overlapping file: take alpha's rewrite, re-apply our v5 delta on top. Never the reverse.
5. **Regenerate, don't merge:** all four+ contract artifacts (`pnpm build-contracts`), `pnpm-lock.yaml` (`pnpm install`), `packages/mobile/pnpm-lock.yaml`.
6. **Dedicated v5 re-audit pass** over every taken-from-alpha file (grep the v4→v5 rename set), gated by full CI build.
7. **DESIGN.md / CLAUDE.md** authorial reconciliation last (non-build-blocking but lockstep-mandatory).

## 5. The cross-cutting theme (surface to the user)

**For every v4 feature/fix alpha added to code we rewrote for v5, does it need re-porting onto the v5 version — and is that coherent?** Sometimes yes and mechanical (re-apply `version:2`/`immutablesHash`, `getBlockData`, `fromStringUnsafe`). Sometimes yes but non-trivial (port `oidc_key_registry` + `config.nr` to v5 aztec-nr, whose v5 primitive compatibility is **unverified**). Sometimes the coherent answer is **"drop our v5 work"** because alpha deleted the whole feature (bridge-relayer TEE port, offchainEventMapping). The 14 ranked uncertainties are exactly the places where this question has no mechanical answer.

## 6. Do-not-do list

- ❌ Straight 31-commit rebase (pays the conflict tax N times).
- ❌ `git checkout --theirs vendor/oxide` (silently downgrades the whole app v5→v4).
- ❌ Line-merge any contract artifact or lockfile (meaningless; regenerate).
- ❌ Trust a "clean" 3-way merge on an overlapping file (alpha's new v4 APIs slip in below your diff's reach).
- ❌ Resurrect deleted-package prefixes (bridge-relayer/ens-gateway) in typecheck scripts / workspace / lockfiles.
- ❌ Let the sdk migration/test code keep a latent `@obsidion/bridge-relayer` import (alpha deleted the package → install breaks).

## Ranked decision items

### 1. The v5 re-migration gap: alpha's rewrites carry v4 APIs a green 3-way merge will silently keep

**What diverged:** The single most consequential theme. For every overlapping file you resolve by 'take alpha's version', alpha's freshly-added code was authored against v4 and still calls v4 APIs our v5 sweep migrated at the merge-base — node.getBlockHeader→getBlockData?.header, getBlock().hash()→.hash, getGasLimits/SimulationOverrides/fee.estimateGas, AztecAddress.fromString→fromStringUnsafe, Fr shapes, event-message construction. Concrete hotspots: backend/src/deploy.ts (ULT-79 rewrite still has `(await wallet.node.getBlock(BlockNumber(1)))?.hash()`), sdk PaylinkService (version:1 + getBlockHeader in both preInstance blocks), sdk ObsidionWallet sendTx path, mobile usePaymentFlow (+468/-107, v4-authored), mobile onboarding.tsx, TokenServiceVerifierAdapter, all four paylink .nr contracts, config.nr, oidc_key_registry. Our small v5 diffs land on merge-base lines alpha replaced, so they drop out and the v4 calls survive — no conflict marker fires. This is not resolvable hunk-by-hunk.

**Default recommendation:** Own it explicitly: after landing on alpha's tree, run a dedicated v5-migration audit pass over EVERY taken-from-alpha overlapping file (grep the merge-base v4→v5 rename set across each), gated by a full CI typecheck/build since local typecheck is blocked by the oxide submodule. Do not trust any file that 3-way-merged 'clean'. Track it as real migration work, not conflict cleanup.

### 2. CREATE2 stealth stack: keep-and-re-port for v5, or adopt alpha's oxide-resolver model?

**What diverged:** Alpha's feat! 3e70bff5e deleted the ENTIRE obsidion CREATE2 stealth-deposit stack (StealthDeposit.sol, StealthDepositFactory, ObsidionStealthResolver, create2.ts, stealth.ts, SweepManager, deriveStealthDepositAddress + all tests/deploy scripts) because ITS consumers were already removed on alpha. Our v5 branch fully depends on it: deploy.ts deploys StealthDepositFactory, and it's imported by front-core StealthAddressAllocator, bridge-relayer, ens-gateway StealthAddressService, sdk/src/index.ts, and mobile onboarding. This one decision drives ~6 l1-bridge modify/delete conflicts plus repo-wide consumer build breakage far beyond l1-bridge.

**Default recommendation:** Keep the v5 stealth stack for THIS branch: re-add the files alpha deleted and keep our v5-adapted consumers. Adopting alpha's oxide-resolver model means re-architecting bridge/gateway/relayer/mobile under v5 — scope this branch (v5 + paylink migration) was never chartered to absorb. Treat oxide-resolver adoption as separate future work. Flag that this deliberately forgoes alpha's product direction; if the product has truly moved off stealth, that is a bigger realignment than a rebase and should be its own effort.

### 3. SDK TokenService verifier surface: alpha's verifyTransferClaims (lazy-claim + XMTP wire-2.0) vs our consumeTransferEventAndVerifyClaims

**What diverged:** Alpha retired the kind:'claim' Operation variant for effect-stream lazy-claim, and replaced the XMTP offchain-envelope wire with 'wire-2.0' (deleted offchainEventMapping.ts + toTransferEventMessage, added xmtpBinding.ts), reshaping TokenService.verifyTransferClaims({...})→{ok,reason,event}. Our v5 branch still carries kind:'claim' and the old offchainEventMapping path. This decision cascades to sdk teeOperation, TokenService, the XMTP module, mobile TokenServiceVerifierAdapter, and the cli xmtp-bot — all of which can only call whichever SDK surface survives.

**Default recommendation:** Adopt alpha's superset wholesale: retire kind:'claim', take wire-2.0, take verifyTransferClaims. Verified our vendored v5 oxide already exports every API alpha's version uses (OutboxWithdrawal, ClaimEffectData/CLAIM_EFFECT_TYPE, messageSecret), so it compiles on v5; keeping two claim architectures is the expensive path. Then v5-adapt alpha's new xmtp/verifier files (they were v4-authored) and grep every package for a lingering kind:'claim' emitter before declaring done.

### 4. paylink_email OIDC (ULT-79): port the new oidc_key_registry contract to v5, and does the paylink MIGRATION target the OIDC ABI or the old EmailRegistry?

**What diverged:** Alpha replaced EmailRegistry with a new oidc_key_registry contract (assert_valid(h_iss,aud,jwk), 7-input claim proof), moved vkey/registry into per-paylink note fields, added vkey_hash:Fr.fromString(ZKJWT_VKEY_HASH) to PaylinkInitParams and a ZKJWT_VKEY_HASH core constant. Our v5 sdk PaylinkInitParams has no vkey_hash field and our v5 core has no ZKJWT_VKEY_HASH; oidc_key_registry does not exist on our v5 branch. This branch IS the paylink migration, and the migration proof-builder targets a paylink claim ABI — if we take alpha's paylink_email without porting oidc_key_registry it won't compile, and if we keep our stale v5 artifact the migration targets the wrong (old EmailRegistry) claim shape.

**Default recommendation:** Port oidc_key_registry to v5 and rebuild paylink_email + all paylink artifacts against alpha's OIDC binding and 6-field note; re-port vkey_hash/ZKJWT_VKEY_HASH into the v5 PaylinkInitParams/EmailPaylinkProcessor; and confirm the MigrationService note-discovery adapter reads the new 6-field PaylinkNote layout (it changes serialization and the token address the exit reclaims). High-consequence: gates both the contracts build and migration correctness.

### 5. bridge-relayer vs alpha's oxide-relayer: does the replacement need v5 migration and our TEE/withdrawal flows re-ported?

**What diverged:** Alpha deleted bridge-relayer entirely and homed a new oxide-relayer package (built on v4) our branch has never seen. Our discarded v5 port of bridge-relayer carries real logic: getBlock({archive}) lookup, withdrawalIndex=0, and a v5 TEE signer surface (signWithdrawalFinalization + signFrozen{Notes,Deposit}RefundFinalization + signUnprocessedDepositRefundFinalization, P256PublicKey/PortalContext typing) that replaced signExit/EscapeDoor variants.

**Default recommendation:** Accept alpha's deletion of bridge-relayer for the mechanics, adopt oxide-relayer, but confirm it targets v5 (alpha built it on v4 → it needs its own v5 pass regardless) and re-port our v5 TEE method surface + archive/withdrawalIndex logic onto it IF it implements those withdrawal/refund flows. Couples to the stealth decision (relayer is a stealth consumer). Note alpha already retired relayer-side L2 claim (96c1f7f54), so the v4 claim path may be intentionally gone — verify before re-porting L2Claimer.

### 6. ens-gateway decommission: keep the CCIP-Read gateway + schnorr tag registration under v5, or accept alpha's feat! deletion?

**What diverged:** Alpha deleted the whole ens-gateway package and retired bot tag registration to resolve-only, cascading to the deleted deploy-ens-dev/staging CI workflows, cli-bot ens.ts/ens.test.ts, backend schnorrAuth, and mobile TagAttestService. Our v5 branch still has ens-gateway (and DESIGN.md documents it), plus an UNSHIPPED, security-relevant v5 schnorr change (verify over Fr.fromBufferReduce(msg) 32-byte field element) our own code flags as 'verify against a real signature before shipping' and requires the mobile native signer to match.

**Default recommendation:** If the v5 branch's own features don't depend on tag resolution, accept alpha's decommission (less code, drops the deleted CI workflows and bot registration cleanly) and drop the unshipped schnorr change. If tag registration survives ANYWHERE post-rebase, the Fr.fromBufferReduce schnorr fix MUST be carried there and validated against a real signature with the mobile signer. Product/architecture call — needs your ratification; DESIGN.md still documents the service.

### 7. obsidion_fpc Config consolidation: port config.nr onto v5, or keep Map-based storage for this release?

**What diverged:** Alpha consolidated the three FPC storage Maps into one DelayedPublicMutable<Config> in a new config.nr, replacing the whole admin/view ABI. config.nr uses v4 aztec-nr storage primitives (ScheduledValueChange, DelayedPublicMutableValues, WithHash) whose v5 compatibility is unverified. Our v5 edit (replace manual TPK_M_HASH_SEP Poseidon2 with canonical user_keys.tpk_m_hash + push_nullifier_unsafe) sits inside alpha's rewritten sponsor fn, and our regenerated ObsidionFPC artifact encodes the OLD Map ABI.

**Default recommendation:** Port to v5: re-apply our tpk_m_hash/push_nullifier_unsafe onto alpha's cfg body, compile config.nr under v5 aztec-nr, and regenerate ObsidionFPC.ts. If v5 aztec-nr lacks those storage primitives (needs a compile check), fall back to keeping the Map-based FPC for this release. Either way regenerate the artifact from merged source — never text-merge it.

### 8. paylink delivery mode: OFFCHAIN (our v5 rename) vs ONCHAIN_CONSTRAINED (alpha SIPA)?

**What diverged:** Alpha flipped all four paylink contracts from MessageDelivery.OFFCHAIN to ONCHAIN_CONSTRAINED (SIPA constrained-delivery note discovery) plus set_sender_for_tags; our v5 sweep set the same deliver() lines to MessageDelivery::offchain(). Same-line semantic conflict in paylink_direct/email/twitter/zkp_name. Our HandshakeRegistry memory notes constrained-delivery flips were already applied in vendor/oxide, so v5 may already lean constrained.

**Default recommendation:** Adopt alpha's ONCHAIN_CONSTRAINED intent expressed in v5 spelling, and verify oracle::notes::set_sender_for_tags exists under v5. This aligns with the handshake/constrained-delivery work already on our branch. Auto-resolution silently picks one mode, so make it deliberate.

### 9. Contract artifacts + class-id/vkey regen under v5 bb

**What diverged:** EXPECTED_PAYLINK_CLASS_IDS, EXPECTED_TOKEN_CLASS_ID, and ZKJWT_VKEY_HASH are bb-version-dependent. Alpha regenerated them for v4; our branch kept stale merge-base values. Every paylink/FPC artifact (ObsidionFPC.ts, PaylinkEmail.ts, PaylinkZKPName.ts) is regenerated-vs-regenerated from divergent sources — text-merging them is meaningless. assertedTokenClassId.test.ts pins different class ids on each side and alpha retargeted TESTNET_ASSERTED_TOKEN_ADDRESS to a staging token.

**Default recommendation:** After reconciling all .nr sources under v5, DELETE and REGENERATE every artifact + the class-id/vkey constants via `pnpm build-contracts` under v5 bb; never git-merge an artifact. Re-derive assertedTokenClassId pins from the post-rebase oxide pin. Confirm whether a v5-built asserted token is actually deployed at alpha's staging address before keeping that address.

### 10. oxide submodule: which v5 tip is canonical, and never resolve the gitlink to alpha's

**What diverged:** The vendor/oxide gitlink is the only oxide overlap. Alpha's tip fa29149 (v4) is a proven strict ANCESTOR of our v5 pin, so our v5 line already contains 100% of alpha's oxide work — resolve to OURS. But our committed pin 2212e8f4 is stale/dirty vs the working-tree checkout eaa8c24, and they are DIFFERENT descendants of fa29149 (2212e8f4 lacks #240/37873bb), not a fast-forward. A naive resolver taking --theirs would silently downgrade the whole app oxide v5→v4.

**Default recommendation:** Before rebasing, decide the canonical v5 tip — default to eaa8c24 (memory: oxide was rebased 2026-07-03; the gitlink was just never re-committed) but confirm it's the tested line — and COMMIT it so the pin isn't dirty mid-rebase. During conflict resolution, always `git checkout --ours vendor/oxide`. Separately verify alpha's late-v4 CONSUMER wiring that rode fa29149 (popup-free k1 registration, 1f616999b) was forward-ported to v5 — the rebase will not do that for you.

### 11. Re-snapshot the v4 generation tree from alpha's HEAD?

**What diverged:** Our dual-generation design vendored a June-30 v4 mobile snapshot (packages/mobile/generations/v4 + obsidion/sdk-mobile-v4) captured at the branch point. Alpha's 118 commits then heavily changed the v4 mobile stack (SIPA deposits, a1 gasless onboarding, withdrawal tracker, oxide Registry, TagAttestService deletion). The snapshot is new-on-our-side-only, so no 3-way merge touches it — whether it's stale is invisible to the rebase.

**Default recommendation:** Re-snapshot the v4 generation tree from alpha's HEAD IF alpha's final v4 build is what's actually deployed to the users who will migrate — otherwise users migrating FROM v4 would run a stale June-30 build that never shipped. Product-timing dependent; couples to the onboarding and stealth decisions. Do it as an explicit post-rebase step, not implicitly.

### 12. Mobile onboarding: adopt alpha's oxide Registry onboarding (TagAttestService deleted) or keep v5 legacy tag-attest?

**What diverged:** Alpha deleted src/platform/TagAttestService.ts and rewrote onboarding onto the oxide 'a1' gasless Registry flow (App-Attest + a new account-service, useOxideAccountRegistration, isTagRegisteredOnRegistry). Our sole v5 edit (account.getTaggingPublicKey()) targets a now-deleted line. _layout.tsx boot was also re-wired by both sides (alpha: teeSignerSource useMemo + early Face-ID + withdrawal-tracker; ours: generation-keyed PXE store + toolchain lookup).

**Default recommendation:** Follows the ens-gateway/tag and account-service direction. If adopting alpha's Registry/account-service model, take onboarding.tsx + _layout.tsx wholesale and re-port to v5 account APIs, re-derive onboarding tests from alpha's suite, and hand-interleave _layout so our generation-keyed store + adoptLegacyPxeStore runs BEFORE alpha's first store consumer. Verify the new @oxide/l1-contracts-mobile wrapper + account-service resolve against the v5 oxide vendor.

### 13. usePaylink taggingSecret refund arg — silent convergence risk (no conflict marker)

**What diverged:** Both branches independently introduced a taggingSecret concept (ours via migration + PaylinkService, alpha via derivePaylinkKeys). Alpha changed both refund hooks to pass paylinkParams.taggingSecret as the 3rd refundPaylink arg (was ciphertext). Git merges the call site cleanly because it's alpha's line — so no marker warns you if the two derivations diverge in meaning/type or if our v5 refundPaylink signature still expects ciphertext there.

**Default recommendation:** Verify the v5 PaylinkService.refundPaylink signature accepts taggingSecret in that position AND that our and alpha's taggingSecret derivations produce the same value/type; add a focused test. Lower blast radius than the others but sneaky precisely because it produces no conflict.

### 14. DESIGN.md / CLAUDE.md reconciliation (doc-only, but lockstep-mandatory)

**What diverged:** Both heavily rewrote overlapping sections describing INCOMPATIBLE architectures. Alpha's v4 rewrite deletes the stealth-bridge/ens-gateway/bridge-relayer narrative and adds SIPA/Registry/oidc/account-service; ours adds v5 single-key-hash prose + MigrationService/generation-versioning sections and corrects the key model. CLAUDE.md's lockstep rule makes correct reconciliation mandatory even though it's non-build-blocking.

**Default recommendation:** Do this LAST, after code settles, as authorial reconciliation: take alpha's restructured tables/sections as the base, re-apply our v5 key-hash prose (it corrects alpha's v4 wording) + migration sections on top, and keep only the alpha v4 narrative (SIPA/Registry/oidc) that actually survived into the v5 branch's final code. Re-stamp the CLAUDE.md version header to v5. Non-blocking for build; blocking for the repo's own lockstep rule.

## Risky files (47)

- oxide: vendor/oxide (gitlink — always resolve --ours; --theirs silently downgrades v5→v4)
- contracts: packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr
- contracts: packages/contracts/contracts/libs/paylink_note/src/lib.nr
- contracts: packages/contracts/contracts/paylink/paylink_direct/src/main.nr
- contracts: packages/contracts/contracts/paylink/paylink_email/src/main.nr
- contracts: packages/contracts/contracts/paylink/paylink_twitter/src/main.nr
- contracts: packages/contracts/contracts/paylink/paylink_zkp_name/src/main.nr
- contracts: packages/contracts/src/artifacts/ObsidionFPC.ts (regenerate, do not merge)
- contracts: packages/contracts/src/artifacts/PaylinkEmail.ts (regenerate, do not merge)
- contracts: packages/contracts/src/artifacts/PaylinkZKPName.ts (regenerate, do not merge)
- contracts: packages/contracts/test/artifacts/assertedTokenClassId.test.ts
- sdk: packages/sdk/src/services/teeOperation.ts
- sdk: packages/sdk/src/services/PaylinkService.ts
- sdk: packages/sdk/src/obsidion/ObsidionWallet.ts
- sdk: packages/sdk/src/xmtp/offchainEventMapping.ts (delete-vs-edit; adopt alpha wire-2.0)
- sdk: packages/sdk/test/utils/assertedTokenOxideSandbox.ts
- sdk: packages/sdk/test/xmtp/offchainEventMapping.unit.test.ts
- backend: packages/backend/src/deploy.ts
- backend: packages/backend/bridge-relayer/src/L1Withdrawer.ts (modify/delete)
- backend: packages/backend/bridge-relayer/src/L2Claimer.ts (modify/delete)
- backend: packages/backend/bridge-relayer/src/createRelayerBackend.ts (modify/delete)
- backend: packages/backend/bridge-relayer/src/tee/ITEESigner.ts (modify/delete)
- backend: packages/backend/bridge-relayer/src/tee/RemoteTEESignerClient.ts (modify/delete)
- backend: packages/backend/bridge-relayer/src/tee/LocalTEESignerClient.ts (modify/delete)
- backend: packages/backend/bridge-relayer/src/tee/registerTeeSigner.ts (modify/delete)
- backend: packages/backend/bridge-relayer/test/create2flow.test.ts (modify/delete)
- backend: packages/backend/ens-gateway/src/utils/schnorrAuth.ts (modify/delete; unshipped v5 schnorr change)
- l1-bridge: packages/l1-bridge/src/deploy.ts
- l1-bridge: packages/l1-bridge/contracts/StealthDeposit.sol (modify/delete)
- l1-bridge: packages/l1-bridge/src/deriveStealthDepositAddress.ts (modify/delete)
- l1-bridge: packages/l1-bridge/scripts/build-oxide-tee.mjs
- l1-bridge: packages/l1-bridge/foundry.toml (must match chosen oxide layout)
- l1-bridge: packages/l1-bridge/package.json
- l1-bridge: packages/l1-bridge/test/integration.test.ts (modify/delete)
- l1-bridge: packages/l1-bridge/test/stealth.test.ts (modify/delete)
- l1-bridge: packages/l1-bridge/test/stealth-derivation-parity.test.ts (modify/delete)
- mobile: packages/mobile/wallet-mobile/src/backend/xmtp/TokenServiceVerifierAdapter.ts
- mobile: packages/mobile/wallet-mobile/app/_layout.tsx
- mobile: packages/mobile/wallet-mobile/app/onboarding.tsx
- mobile: packages/mobile/wallet-mobile/src/hooks/usePaymentFlow.ts
- mobile: packages/mobile/wallet-mobile/test/onboarding/onboarding.test.tsx
- front-core: packages/front-core/src/hooks/usePaylinkEmail.ts
- coreconfig: pnpm-workspace.yaml (hand-merge: alpha backend list + our v5 oxide list)
- coreconfig: pnpm-lock.yaml (regenerate via pnpm install; never line-merge)
- coreconfig: DESIGN.md (authorial reconciliation)
- ci: .github/workflows/deploy-ens-dev.yml (modify/delete)
- ci: .github/workflows/deploy-ens-staging.yml (modify/delete)
