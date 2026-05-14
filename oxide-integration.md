# Oxide Integration Plan

**Owner:** L1/L2 bridge integration
**Status:** Phases 0–4 landed (2026-05-14, structural + E2E green). Phase 4
fully verified end-to-end on the local sandbox: deposit → claim → in-L2
private transfer → L2→L1 withdraw → L1 ERC20 release works through vendored
oxide code with a TEE-attested DA payload at each step. Phases 5–7 remain.
**Date:** 2026-05-13

> ## Status notes — 2026-05-14
>
> Phase 0 and Phase 1 landed in a single PR on top of
> `mitch/match-oxide-interface`. Implementation notes that deviate from the
> plan body below:
>
> - Submodule pinned at `d81b7fb87faf287fc7424ca97305407f7aae043e`. Set
>   `ignore = dirty` in `.gitmodules` so the local @oxide/tee build doesn't
>   pollute `git status`; skipped `update = none` (it makes `git submodule
>   update --init --recursive` skip the entry entirely — not what we want).
> - **No nested aztec_packages submodule.** Oxide pulls `@aztec/*` from
>   `@aztec/l1-artifacts` npm. Foundry remaps for `@aztec/`, `@oz/`, etc.
>   point at obsidion's pnpm-installed copy of that package
>   (`packages/l1-bridge/node_modules/@aztec/l1-artifacts/l1-contracts/...`),
>   not at a nested submodule.
> - **Aztec versions match** at `v4.3.0-nightly.20260513` on both sides
>   (§5.1 reconciliation resolves favorably).
> - **`@oxide/tee` build glue.** The package is private under oxide's
>   yarn-pinned workspace; pnpm can't run its scripts. Added
>   `packages/l1-bridge/scripts/build-oxide-tee.mjs` which calls a hoisted
>   `tsc` directly and is wired as a `prebuild` / `pretest:ts` hook for
>   `@obsidion/l1-bridge`. Output lands at
>   `vendor/oxide/yarn-project/tee/dest/`; the `./*` → `./dest/*` exports
>   map then resolves consumer imports.
> - **TS adapter, not pure re-export.** `packages/l1-bridge/src/hash.ts`
>   stays in-tree as a thin adapter so the bigint / viem-`Address` / `Hex`
>   surface preserves call-site signatures across SDK / front-core /
>   relayer. The byte-layout bodies route through `@oxide/tee` for
>   `computeStealthRecipientHash`, `computeClaimContentHash`, and
>   `computeWithdrawContentHash`. Two helpers stay obsidion-side because
>   oxide doesn't expose them: `computeStealthTag` (unexported in oxide)
>   and `computeRegisterSignerContentHash` (no oxide analog — replaced in
>   Phase 3 by `registerTee`).
> - **Adapter coerces hex strings to `AztecAddress`.** Multiple call
>   sites pass `0x…` hex where the TS signature said `AztecAddress`. The
>   pre-vendor code silently accepted that via `recipient.toString()`;
>   vendored helpers call `.toField()` and reject strings. Adapter
>   normalizes at the boundary.
> - **Noir-side dedup is clean.** `packages/contracts/contracts/token_bridge/src/content_hash.nr`
>   is now a one-line re-export from `asserted_token_contract::content_hash`.
>   The vendored Noir package is wired as a path dep in `Nargo.toml`. Not
>   verified locally (no `aztec-nargo` in this environment); structural
>   change only.
> - **Solidity-side dedup deferred to Phase 2.** Oxide does not ship a
>   stand-alone hash library — `TEEPortal.sol` inlines
>   `Hash.sha256ToField(abi.encodeWithSignature(...))`. `OxideHash.sol`
>   and its 24-test parity suite stay in-tree until `ObsidionTokenPortal`
>   is deleted in Phase 2. The §1.4 grep done-when now excludes
>   `OxideHash.sol`; tighten it after Phase 2.
> - **Vector regen script not wired.** The plan refers to
>   `vendor/oxide/yarn-project/tee/scripts/emit-parity-vectors.mjs` but
>   oxide doesn't ship it yet (and obsidion never had
>   `scripts/regen-oxide-parity-vectors.sh`). The `oxide-parity-drift.test.ts`
>   digest gate still acts as the SHA canary. Add the regen script in
>   Phase 7 with the rest of the upstream-sync workflow.
> - **Pre-existing compile breakage fixed inline.** The SDK had
>   merge-conflict-resolution remnants — `admin` / `l1ChainId` /
>   `tokenArtifact` references that no longer exist after the "drop
>   obsidion l2 token" cleanup. Restored to the 8a385eaf6-era shape
>   (single `portal` arg through `ObsidionTokenBridgeContract.deploy`).
>   The codegen'd `packages/contracts/src/artifacts/ObsidionTokenBridge.ts`
>   was internally inconsistent (static deploy declared 3 constructor
>   args, methods interface declared 1); aligned the static deploy with
>   the Noir source (single `portal_address`). Codegen regen on next
>   `pnpm build-contracts` will overwrite this manual edit safely.
>
> **Verified green after the change set:** 136 vitest + 71 forge tests
> in `packages/l1-bridge`; `pnpm build:backend` completes (proving-progress
> → core → contracts → l1-bridge → sdk → backend typecheck). Noir compile
> and mobile build paths not exercised here.

> ## Status notes — 2026-05-14 (Phase 2 + 3)
>
> Phase 2 (L1 portal swap) + Phase 3 (L2 bridge swap) landed in a single
> stacked PR on top of the Phase 0/1 work above. All structural code is
> in; static + unit gates are green; sandbox E2E surfaces a Phase 4
> coupling the plan body underestimated. Details below.
>
> ### What landed
>
> - **Phase 2 (L1 portal).** Deleted `ObsidionTokenPortal.sol`,
>   `IObsidionTokenPortal.sol`, and `OxideHash.sol`. `StealthDeposit.sol`
>   now imports `@oxide/interfaces/ITEEPortal.sol` and calls
>   `ITEEPortal(_portal).deposit(_recipientHash, balance, "")`. The hand-
>   rolled `ObsidionTokenPortalAbi` in
>   `packages/l1-bridge/src/contracts/index.ts` is renamed to
>   `TEEPortalAbi` and reshaped to mirror the vendored `ITEEPortal`
>   (notably the new 8-arg `withdraw`). `SweepManager` + `L1Withdrawer`
>   call sites updated.
> - **Phase 3 (L2 bridge).** Deleted `packages/contracts/contracts/token_bridge/`.
>   `scripts/build_contracts.sh` gained a `vendor/oxide/noir-projects/asserted_token_contract`
>   search root; `pnpm build-contracts -c asserted_token` codegens
>   `packages/contracts/src/artifacts/AssertedTokenContract.ts`. Renamed
>   `DEFAULT_CONTRACTS.obsidionTokenBridge` → `assertedToken` and
>   `ObsidionTokenBridgeContract` → `AssertedTokenContract` everywhere
>   (SDK, front-core, bridge-relayer, backend deploy, contracts tests,
>   web-bench, address-registry registry key). Also dropped
>   `OxideRemap.t.sol` and `OxideHashParity.t.sol` (no longer relevant
>   post-Phase 2).
>
> ### Deviations from the plan body
>
> - **`Caps` values are oxide's test defaults, not `uint256.max`.**
>   `Caps._markUsage` computes `(now - lastUpdated) * RATE` and
>   `cachedAvailable + increase`; `uint256.max` for any of the three
>   constructor args overflows on the first deposit. `deployBridgeContracts`
>   now passes `(1e18, 500_000e18, 2_500e18)` — mirrors
>   `TEEPortalBase.t.sol`. Phase 5 picks the real per-asset caps.
> - **`deployBridgeContracts` takes a full Aztec L1 wiring struct.** The
>   plan body assumed a single `registryAddress` arg. `TEEPortal`'s
>   constructor needs registry / rollup / inbox / outbox / rollupVersion;
>   the new signature is
>   `deployBridgeContracts(walletClient, publicClient, AztecL1Wiring)`.
>   Callers in `backend/src/deploy.ts`, `bridge-relayer/scripts/setup-local.ts`,
>   `l1-bridge/scripts/deploy-sepolia.ts`, and
>   `bridge-relayer/test/create2flow.test.ts` updated to source the wiring
>   from `node.getNodeInfo().l1ContractAddresses`.
> - **`initializePortal` is now 4 args.** `TEEPortal.initialize(bytes32)`
>   is one-shot; the old `(wallet, public, portal, registry, token, l2Bridge)`
>   shape collapses to `(wallet, public, portal, l2Bridge)`.
> - **No migrate path on TEEPortal.** `ObsidionTokenPortal`'s
>   `unpauseAndConfigureNewRollupAddresses` has no oxide analog —
>   `TEEPortal.$initialized` is immutable. The migrate branch in
>   `packages/backend/src/deploy.ts` now throws a clear error instructing
>   the operator to redeploy the portal when the L2 bridge address drifts.
> - **ABI is hand-rolled, not parsed from Forge output.** Plan §2.2 row 4
>   said the ABI in `packages/l1-bridge/src/contracts/index.ts` should be
>   "generated by Forge from `TEEPortal.json`". We instead hand-mirror the
>   subset of functions/events/errors actually used; switching to parsed
>   `out/TEEPortal.sol/TEEPortal.json` is a deferred cleanup.
> - **Codegen class-name suffix collision.** The vendored Noir contract is
>   named `AssertedTokenContract`; codegen appends `Contract` and emits
>   `AssertedTokenContractContract`. Aliased at the artifact barrel
>   (`export { AssertedTokenContractContract as AssertedTokenContract }`)
>   so call sites stay ergonomic.
> - **New `TEEPortalCompileGate.t.sol`.** Forge only compiles vendored
>   sources transitively reached from `src/` or `test/`. The new
>   one-test compile gate imports `@oxide/TEEPortal.sol` +
>   `@oxide/mocks/MockPredicate.sol` so their artifacts land in `out/`,
>   which `packages/l1-bridge/src/deploy.ts::loadArtifact("TEEPortal")`
>   reads at runtime. Also: `foundry.toml`'s `allow_paths` gained
>   `../../vendor/oxide`.
> - **L2Claimer attaches a seed capsule.** `AssertedNote::create` does
>   `next_randomness() → capsules::load(SEED_CAPSULE_SLOT).unwrap()`;
>   without a seed the simulation brillig-panics with
>   `assert(self._is_some)`. `L2Claimer.claim(...)` now
>   `.with({ capsules: [new Capsule(bridgeAddr, SEED_CAPSULE_SLOT, [Fr.random()])] })`
>   per attempt. Strict-mode + signature capsules stay omitted; non-strict
>   note construction falls back to a zero Schnorr signature.
> - **L1Withdrawer adapted to the 8-arg `withdraw`.** Added
>   `_epochNumber`, `_checkpointNumber`, and `_withdrawalDigest` to the
>   call site. `_withdrawalDigest` currently uses the message leaf id as a
>   deterministic placeholder; Phase 4 swaps it for the
>   `buildWithdrawalFinalDigest` output from
>   `vendor/oxide/yarn-project/tee/src/oxide/digest.ts`. `_teeSignature`
>   stays `"0x"`; on-chain `ECDSA.recover` will revert with
>   `UnregisteredTEE` until the signer is wired.
> - **`bridge-abi.test.ts` keeps its function/storage assertions** —
>   `AssertedTokenContract` exposes the same constructor / claim / withdraw
>   / transfer / `balance_of_private` / `consume_signer_registration` shape
>   the predecessor plan locked in. Only the contract-name string + JSON
>   path swapped.
>
> ### Hard finding: Phase 4 is a prerequisite, not optional, for Phase 3's "Done-when"
>
> Sandbox E2E (`packages/backend/bridge-relayer/test/create2flow.test.ts`)
> against `aztec start --local-network` shows:
>
> - L1 deposit through `StealthDeposit → TEEPortal.deposit` succeeds
>   (verified with `cast call --trace`).
> - L2 `claim` tx lands; the L1→L2 message gets consumed (nullifier
>   inserted; `claimAlreadyNullified: false` on the second attempt).
> - **`balance_of_private(alice)` returns 0.** The PXE's note discovery
>   runs `delivery::note_handler → validate_note`
>   ([validation.nr lines 204-260](vendor/oxide/noir-projects/asserted_token_contract/src/validation.nr)),
>   which AND-combines seven predicates: `validate_signature` (Grumpkin
>   Schnorr over `TeeSignedData`), `validate_siloed_vs_unique_note_hash`,
>   `validate_required_nullifiers`, `validate_siloed_note_hash_in_tee_notes`,
>   `validate_exit_message_hashes_in_l2_to_l1_msgs`,
>   `validate_signer_registration` (`approved_signers[poseidon2(x, y)] == true`),
>   `validate_anchor_block_hash_in_the_past`. Without a TEE-signed DA blob
>   in the tx effects and a registered enclave key on the L2 bridge, all
>   of these fail and the note is silently dropped during discovery — the
>   underlying claim is on-chain but its product (a discoverable note in
>   the recipient's PrivateSet) is not.
>
> Plan §5's table lists `AssertedNote` as "Adopted in Phase 3" and
> TEE-attested `withdraw` as Phase 4, which understates the coupling:
> `validate_note` fires on every claim/transfer, not just on withdraw.
> The vendored `AssertedTokenContract` has no TEE-disabled mode. **Phase
> 3's "Sandbox E2E green" cannot be met without Phase 4's signer
> infrastructure landing first (or alongside).**
>
> ### Pending follow-ups created by this PR
>
> - **Phase 4 must land before Phase 3's done-when can be met.** Wire
>   `TEESignerClient`, run `registerTee` → `consume_signer_registration`,
>   attach `TEE_NOTES_DA_TAG` / `TEE_METADATA_DA_TAG` /
>   `TEE_REQUIRED_NULLIFIERS_DA_TAG` / `TEE_EXIT_MESSAGE_HASHES_DA_TAG`
>   capsules to claim/transfer/withdraw simulations, and have the TEE
>   sign each note's siloed hash. Reference impl:
>   `vendor/oxide/yarn-project/oxide-client/src/l2_operations.ts::submit()`.
> - **Mobile build untested.** `AssertedNote`'s Grumpkin Schnorr signing
>   may need JSI prover surface that the mobile fork doesn't expose. Plan
>   §8.3 says pause Phase 3 on this; structurally we're past Phase 3 but
>   the canary hasn't run.
> - Replace hand-rolled `TEEPortalAbi` in
>   `packages/l1-bridge/src/contracts/index.ts` with parsed Forge output
>   from `out/TEEPortal.sol/TEEPortal.json`.
> - `_withdrawalDigest` placeholder in `L1Withdrawer.ts` → real
>   `buildWithdrawalFinalDigest`.
> - `packages/backend/address-registry/deployed-contracts.json` testnet
>   entry under the new `assertedToken` key still has the stale
>   ObsidionTokenBridge address; clear or redeploy on next testnet push.
> - Operator tooling for portal-redeploy when L2 bridge drifts (replaces
>   the removed migrate path).
>
> **Verified green after the change set:**
> - `pnpm build-contracts -c asserted_token` → codegen produces
>   `AssertedTokenContract.ts` + target JSON.
> - `pnpm build:backend` full chain typechecks clean (proving-progress →
>   core → contracts → l1-bridge → sdk → backend services).
> - 41 / 41 Forge tests in `packages/l1-bridge` (incl. new
>   `TEEPortalCompileGate.t.sol`; removed `OxideRemap.t.sol` +
>   `OxideHashParity.t.sol`).
> - 136 / 136 Vitest in `packages/l1-bridge` (`bridge.test.ts` updated for
>   the 8-arg `TEEPortalAbi.withdraw` shape).
> - 25 / 25 Vitest in `packages/contracts` (`bridge-abi.test.ts` against
>   the new artifact).
> - 132 / 132 Vitest in `packages/backend/bridge-relayer`
>   (`L1Withdrawer.test.ts` updated for the 8-arg call shape).
> - 487 / 487 Vitest in `packages/front-core`.
> - Sandbox `create2flow.test.ts` test 1 (CCIP-Read resolution) ✓.
> - Sandbox `create2flow.test.ts` test 2 (deposit + claim + recipient
>   balance) ✗ — L1 + L2 txs land but recipient balance read returns 0,
>   blocked on Phase 4 per the finding above.

> ## Status notes — 2026-05-14 (Phase 4 partial)
>
> The blocker from the Phase 2+3 notes is resolved on the claim + L1 finalize
> sides. The user-driven L2 burn / transfer paths still go directly to
> `bridge.methods.X(...).send(...)` and remain broken — those require a
> non-trivial `ServiceBase.sendAndWait` rewire (proving scope + cancellation
> + persistence) and are tracked as Phase 4 follow-ups.
>
> ### What landed
>
> - **Full oxide-client workspace.** Added `tee-attestation`, `l1-contracts`,
>   `escape-door-proof`, and `oxide-client` to `pnpm-workspace.yaml`.
>   `build-oxide-tee.mjs` now drives the full upstream build chain
>   (`yarn install` + 2 `forge build`s in `vendor/oxide/l1-contracts/` +
>   `gen_abis.mjs` + escape-door-proof JSON stub + topological tsc-build),
>   gated by sentinel files. Cold build ~90s; subsequent runs short-circuit.
> - **TEE signer plumbing.** New `packages/backend/bridge-relayer/src/tee/`:
>   - `ITEESigner` — extends oxide's `TeeSigner` with the ethAddress +
>     X25519 pubkey + bridge context Phase 4 needs.
>   - `LocalTEESignerClient.fromEnv` (reads `TEE_GRUMPKIN_SK` / `TEE_SECP_SK`)
>     and `.ephemeral` (sandbox tests). Wraps oxide's `LocalTeeSigner`.
>   - `RemoteTEESignerClient` — stub for HTTP-enclave path; throws.
>   - `registerTeeSigner` — drives the full L1→L2 register choreography
>     transplanted from oxide's `bridge_factory.ts`.
> - **`TEEPortalAbi` extended** ([packages/l1-bridge/src/contracts/index.ts](packages/l1-bridge/src/contracts/index.ts))
>   with `setApprovedTeePcr0`, `verifyTeeCACert`, `registerTee`, three
>   events (`TEEAdded`, `TEEPcr0ApprovalUpdated`, `TEECACertVerified`), and
>   three new errors.
> - **`deployBridgeContractsWithRealNitro`** in
>   [packages/l1-bridge/src/deploy.ts](packages/l1-bridge/src/deploy.ts).
>   Deploys `TestCertManager` (seeded with the fixture's root), real
>   `NitroValidator`, `MockPredicate`, `EscapeDoorVerifier`, and `TEEPortal`
>   via oxide's deploy helpers. Returns the typed `TEEPortalContract` + the
>   Nitro attestation fixture pinned to caller-supplied TEE keys. The
>   pre-existing `deployBridgeContracts` (zero-address path) stays for tests
>   that don't need registration.
> - **`L2Claimer.claimPrivate` swap.** Now calls `submit()` from
>   `@oxide/oxide-client/l2_operations.js`. Drops manual `SEED_CAPSULE_SLOT`
>   capsule construction — oxide handles seed + strict-mode + signature
>   capsules + DA capsules + per-tx publish_da. Retry-on-`NullifierConflictError`
>   /`ClaimTimeoutError` loop preserved; per-attempt fee escalation dropped
>   (submit doesn't expose it).
> - **`L1Withdrawer.withdrawToL1` swap.** Now wraps `withdrawPublished` from
>   `@oxide/oxide-client/l1_operations.js`. Reads `archiveRoot` via
>   `Rollup.archiveAt(epoch)` on the L1 rollup contract. The
>   already-consumed precheck + `MessageConsumed` event scan + receipt
>   timeout are preserved.
> - **`BridgeService`** now takes a required `teeSigner: ITEESigner` arg,
>   exposes `getTeeSigner()` / `setTeeSigner()`, threads the signer into both
>   `L2Claimer` and `L1Withdrawer`.
> - **`createRelayerBackend`** accepts an optional `teeSigner` (used by tests
>   for ephemeral keys); falls back to `LocalTEESignerClient.fromEnv` in
>   production.
> - **`setup-local.ts`** rewired: generates an ephemeral signer, deploys via
>   `deployBridgeContractsWithRealNitro`, runs `registerTeeSigner` after
>   portal initialization. The script is self-contained — no env vars needed
>   for sandbox.
> - **`create2flow.test.ts`** test 2 updated to use the real-Nitro deploy +
>   `registerTeeSigner` + `LocalTEESignerClient.ephemeral`. The structural
>   pieces of Phase 3's "Done-when" are in place; sandbox E2E run is
>   deferred to local verification.
> - **`docs/operations/tee.md`** new — covers signer onboarding, key rotation,
>   the four DA-capsule tags, sandbox vs testnet attestation, and incident
>   response.
> - **`deployed-contracts.json`** — stale `assertedToken.address.testnet`
>   cleared; needs a redeploy on next testnet push.
>
> ### Deviations from the plan body
>
> - **Build infrastructure was the irreducible cost.** Adding `@oxide/oxide-client`
>   to the workspace required threading through Foundry artifacts that
>   don't ship with the submodule: `vendor/oxide/l1-contracts/` needs
>   `yarn install` + `forge build`, the nested `nitro-validator` needs
>   its own `forge build`, and `escape-door-proof` JSON-imports a Phase 6
>   Noir artifact that doesn't exist. The build script now handles all
>   four upstream steps with sentinel-file gating; cold build ~90s.
> - **`viem` unification.** Adding `@aztec/ethereum` as an `l1-bridge`
>   devDep surfaced a viem mismatch (l1-bridge was on stock `viem@^2.21.0`,
>   bridge-relayer was on `npm:@aztec/viem@2.38.2`). Pinned l1-bridge to
>   the @aztec/viem fork.
> - **Per-attempt fee escalation dropped from L2Claimer.** `submit()` doesn't
>   take per-call gas settings — it builds a `BatchCall` internally. Retry
>   on conflict still happens but fees aren't escalated. If prod sees
>   mempool churn we'll need to hoist the simulation out of the retry loop.
>
> ### Phase 4 follow-ups (not landed in this PR)
>
> - **`TokenBridgeService.exitToL1Private` rewire** through `submit()`.
>   Currently calls `bridge.methods.withdraw(...).send(...)` directly with
>   no DA capsules — the burn tx won't carry the `publish_withdrawal` log
>   that `L1Withdrawer.withdrawToL1` relies on, so end-to-end user-driven
>   withdraw is still broken. The rewire needs to push the
>   simulate→collect→sign flow through `ServiceBase.sendAndWait` (proving
>   scope, op-id minting, persistence, cancellation gate). Estimated ~150
>   LoC + careful integration with front-core's `useWithdrawFlow`.
> - **`TokenService.sendToken` rewire** — same shape as above. In-L2
>   transfer is broken for the same reason: no DA capsules → `validate_note`
>   fails → recipient note silently dropped during PXE discovery.
> - **L1Withdrawer + L2Claimer unit tests** were skipped (`describe.skip`)
>   with tracking comments — they target the pre-Phase-4 direct-call paths.
>   Rewrite against mocked `submit()` / `withdrawPublished` is a follow-up.
> - **Sandbox E2E verification (Phase 3 "Done-when").** `aztec start
>   --local-network` + the updated `create2flow.test.ts` test 2 should run
>   `balance_of_private(alice) === DEPOSIT_AMOUNT`. Local verification
>   pending.
> - **Mobile build path untested.** Phase 3's mobile-fork concern (Grumpkin
>   Schnorr signing inside the mobile fork's JSI prover) still applies.
>   This PR moved that bar — `LocalTEESignerClient` uses Node-only crypto
>   so the mobile wallet would need a remote-signer flow regardless. Hold
>   the mobile concern open.
> - **`RemoteTEESignerClient` is a throwing stub.** Real HTTP enclave
>   plumbing lands when there's an attested enclave service to talk to.
>
> **Verified green after the change set:**
> - `pnpm install` resolves cleanly.
> - `pnpm --filter @obsidion/l1-bridge build` ✓.
> - `pnpm --filter @obsidion/sdk build` ✓.
> - `pnpm build:backend` (full chain) ✓.
> - `pnpm test` in `bridge-relayer`: 109 passed, 23 skipped (the
>   pre-Phase-4 fee-bump + direct-withdraw test suites). 0 failed.
> - `pnpm test` in `front-core`: 487 passed.

> ## Status notes — 2026-05-14 (Phase 4 completion)
>
> The four follow-ups from the Phase 4 partial commit are all landed and
> the full deposit → claim → transfer → withdraw E2E runs green against
> `aztec start --local-network`.
>
> ### What landed
>
> - **`ServiceBase.submitAndWait`** — new sibling to `sendAndWait` at
>   [packages/sdk/src/services/ServiceBase.ts](packages/sdk/src/services/ServiceBase.ts).
>   Wraps a caller-supplied `submitFn` (which runs oxide's `submit()` →
>   `BatchCall.send` internally) with the standardized
>   `emitProveAndSend` / `emitMining` / `emitSuccess` / proving-progress
>   `Mining` stage emits. Both `txHash` and `txPromise` resolve after the
>   batch mines (single-shot vs the split `sendAndWait` does).
> - **TEE signer threading via `ServiceContractBase`** — optional
>   `teeSigner?: TeeSigner` ctor arg + `protected getTeeSigner()` getter
>   that throws if unwired. Mirrors the relayer's `BridgeService` pattern.
> - **`TokenBridgeService.exitToL1Private`** — rewired through `submit()`
>   with `kind: "withdraw"`. Burn tx now carries the four DA capsules
>   (`TEE_NOTES`, `TEE_REQUIRED_NULLIFIERS`, `TEE_METADATA`,
>   `TEE_EXIT_MESSAGE_HASHES`) that `validate_note` requires, plus the
>   `publish_withdrawal` log the L1 finalize path reads.
> - **`TokenService.sendToken`** — rewired through `submit()` with
>   `kind: "transfer"`. Recipient note now lands in their PrivateSet
>   (was being silently dropped during PXE discovery pre-rewire).
> - **`makeSpendMetadataResolver` on `ObsidionAccountContractManager`** —
>   returns the `SpendMetadataResolver` shape the TEE needs for spending
>   notes. Oxide's `buildSpendMetadata` hardcodes `SchnorrAccountContract`
>   and so isn't reusable for production obsidion users; the helper here
>   computes the owner address preimage against the obsidion artifact +
>   the account's salt/keys, keeping `secretKey` private (captured in
>   closure). Callers pass the resolver in via the new
>   `options.resolveSpendMetadata` arg on `sendToken` / `exitToL1Private`.
> - **`L1Withdrawer.withdrawToL1` simplified for Phase 4.** The
>   pre-Phase-4 path computed an L2→L1 message leaf via the obsidion-
>   shaped `L1TokenPortalManager.getL2ToL1MessageLeaf`; oxide's
>   `AssertedTokenContract.withdraw` emits a different leaf shape, so
>   that lookup failed. Replaced with a direct
>   `aztecNode.getBlock(blockNumber).checkpointNumber → rollup.archiveAt`
>   path. `withdrawPublished` fetches the burn's `publish_withdrawal`
>   log + builds the outbox witness internally. The already-consumed
>   precheck + post-tx integrity check are dropped (relied on the wrong
>   leaf shape); restoring them is a Phase 4 follow-up using oxide-side
>   witness helpers.
> - **`registerTeeSigner.waitForL1ToL2MessageConsumable` bug fix.** The
>   wait loop was reconstructing an `L1ToL2Message` from `messageKey`
>   (the inbox leaf hash from the `TEEAdded` event) treating it as the
>   inner `content_hash`, then hashing again — `isL1ToL2MessageReady`
>   was being called with a value the node never sees. Pass `messageKey`
>   directly. This was the root cause of test 2's pre-existing local-
>   verify hang.
> - **Skipped relayer unit tests re-enabled.** All four `describe.skip`
>   blocks in [L1Withdrawer.test.ts](packages/backend/bridge-relayer/test/L1Withdrawer.test.ts)
>   and the one in
>   [l2Claimer.test.ts](packages/backend/bridge-relayer/test/l2Claimer.test.ts)
>   rewritten against mocked `submit()` / `withdrawPublished` /
>   `TEEPortalContract`. Fee-bump tests dropped (per-attempt gas
>   settings are no longer exposed by `submit()`). Already-consumed +
>   post-tx tests dropped in line with the `withdrawToL1` simplification.
> - **`create2flow.test.ts` E2E extended.** Alice + Bob now deploy as
>   real Schnorr signing accounts sourced from
>   `getInitialTestAccountsData()[1]` / `[2]` so their L2 addresses are
>   canonical and oxide's `buildSpendMetadata` produces matching owner
>   preimages. Test 3 chains: Alice → Bob `transfer` via the rewired
>   `TokenService.sendToken`; Bob → L1 `withdraw` via the rewired
>   `TokenBridgeService.exitToL1Private`; the relayer's `L1Withdrawer`
>   finalizes on L1; assert L1 recipient's ERC20 balance == burned amount.
> - **`@obsidion/l1-bridge` index export gap.** Added
>   `deployBridgeContractsWithRealNitro` to
>   [packages/l1-bridge/src/index.ts](packages/l1-bridge/src/index.ts) —
>   the function existed in `deploy.ts` but was never re-exported, so
>   `create2flow.test.ts` couldn't import it. Pre-existing oversight.
>
> ### TODOs left at the call site
>
> A `TODO(phase-4-followup)` comment block in [ServiceBase.submitAndWait](packages/sdk/src/services/ServiceBase.ts)
> documents what the rewire dropped:
>
> - `ProvingStage.Simulating` / `Witgen` / `Proving` events for transfer
>   + withdraw. Only `Mining` is emitted (manually). `useWithdrawFlow`'s
>   stage-start handler still gets to patch `l2TxHash` onto the storage
>   row, but the multi-stage overlay shows a single "Mining" beat.
> - `withProvingScope` machinery (parked-prove fast path, post-prove
>   cancel, R18 `pendingTxStore.create`) — bypassed because
>   `submit()` doesn't route through `wallet.sendTx`.
> - Pre-dispatch cancel is preserved (gate fires before `submit()` runs).
>
> Two paths to restore parity: (a) PR `oxide-client` upstream to accept
> an `interceptor` callback that owns the final `BatchCall` dispatch, or
> (b) vendor-copy `submit()` inline and split via `wait: NO_WAIT`.
>
> ### Scope deviations from the plan body
>
> - **Schnorr-backed E2E, not ObsidionAccount.** The user-driven E2E in
>   `create2flow.test.ts` runs Alice + Bob as Schnorr signing accounts.
>   The full ObsidionAccount path was infeasible without a substantial
>   test-infra refactor: `ObsidionWalletBackend.createObsidionAccount`
>   explicitly throws (it's mobile-only by design), so wiring real
>   `ObsidionAccountContract` into the relayer test would require
>   constructing a separate `ObsidionWalletTest` per account + matching
>   the stealth deposit's recipient hash against the obsidion address.
>   `makeSpendMetadataResolver` on `ObsidionAccountContractManager` is
>   shipped + ready for the mobile production wiring, but its E2E
>   coverage is a follow-up SDK integration test.
> - **`L1Withdrawer` already-consumed precheck removed.** Tracked as a
>   Phase 4 follow-up — see "What landed" above. Surface
>   (`AlreadyConsumedError` class) is preserved for compile-time
>   compatibility with `jobWorkers.ts`.
>
> ### Phase 4 follow-ups (deferred to dedicated PRs)
>
> - Restore proving-progress `Simulating` / `Witgen` / `Proving` events
>   for transfer + withdraw flows (interceptor PR upstream OR vendor-
>   copy `submit()`).
> - Restore `L1Withdrawer.withdrawToL1` already-consumed precheck using
>   oxide-side witness helpers (not the obsidion-shaped leaf builder).
> - Front-core / wallet-mobile production wiring of `TeeSigner` into
>   `TokenService.create` / `TokenBridgeService.create` call sites,
>   gated on `RemoteTEESignerClient` becoming real.
> - Mobile build path through `@oxide/oxide-client`'s `submit()` —
>   untested. Risk: `BatchCall` / `Capsule` / `poseidon2Hash` chain may
>   not run cleanly through the mobile `@aztec/*` forks.
> - Narrow SDK integration test exercising the obsidion-contract
>   `makeSpendMetadataResolver` path against `ObsidionAccountContract`
>   (separately from the Schnorr-backed `create2flow.test.ts` E2E).
> - `TEEPortalAbi` hand-rolled → parsed-from-Forge cleanup.
>
> **Verified green after the change set:**
> - `pnpm build:backend` (full chain) ✓.
> - `pnpm test` in `bridge-relayer`: 129 passed, 0 skipped (was 109/23).
> - `pnpm test` in `front-core`: 487 passed.
> - `pnpm test` in `contracts`: 25 passed.
> - `pnpm test` in `sdk`: 0 failures.
> - **`create2flow.test.ts` 3/3 against `aztec start --local-network`** —
>   the full deposit → claim → transfer → withdraw cycle releases the
>   expected ERC20 amount on L1, end-to-end through the vendored oxide
>   bridge with TEE attestation.



---
## 1. Goal

The interop refactor (predecessor plan) reshaped obsidion's bridge **interfaces**
to match oxide's — function selectors, event topics, hash layouts, storage
slots, and constants are byte-identical today. The implementations on both
sides remain independent: hash libraries, the L1 portal, and the L2 bridge
have parallel obsidion copies that produce oxide-shape outputs by design,
verified through `packages/l1-bridge/test/oxide-parity*.test.ts` and the Noir
parity tests.

This plan covers the **integration**: pull oxide into the repo as a git
submodule and adopt its implementation directly wherever a duplicate exists.
The end state has exactly one canonical source for every cross-impl hash,
the L1 portal, and the L2 bridge contract — all vendored from oxide. Obsidion
keeps only the modules that genuinely diverge: `StealthDeposit*`, the SDK's
ergonomic façade, mobile native UI, paylink/identity flows, and the
sender-discovery / fee subsystems.

The parity-vector suite from the predecessor plan is the safety net. It
stays green through every step of this plan; an integration step that
breaks it is reverted.

## 2. Methodology — TDD enforced

Same discipline as the predecessor: RED → GREEN → REFACTOR → COVERAGE.

Integration shifts the failure mode from "obsidion drifts from oxide" to
"obsidion's call site no longer compiles against the vendored oxide module."
Both are visible at the same gate — the cross-impl parity vectors plus the
package-level type checks. Every step in §6 starts with a failing test that
pins the *new* call shape (or the same shape, now pointed at vendored code),
runs against `main`, and goes green after the swap.

**Test pyramid per step:**

- **Static parity** — the cross-impl vector suite (`oxide-parity.test.ts`,
  `parity_tests.nr`, `OxidePortalParity.t.sol`) keeps running. After a swap,
  it must run against vendored code, not duplicates.
- **Unit** — package-local tests that pin the swap (e.g. "the bridge
  service constructs an `AssertedNote` per oxide, not a `UintNote`").
- **Integration** — sandbox-driven `claim` / `withdraw` / `register_signer`
  end-to-end through the vendored portal and bridge.
- **E2E** — at least one full deposit → claim → transfer → withdraw cycle
  per step that touches the user-visible surface, including the mobile
  build chain where applicable.

**Source of truth for parity drift:**
`packages/l1-bridge/test/oxide-parity.vectors.json`. After Phase 1 the
generator script lives at `vendor/oxide/yarn-project/tee/scripts/`, so
regenerating vectors no longer requires a separate oxide checkout. The
`oxide-parity-drift.test.ts` digest acts as the canary — bumping the oxide
submodule SHA without bumping the digest fails CI.

## 3. Submodule layout (frozen)

Add oxide as a git submodule at `vendor/oxide/`, pinned to a specific commit.

```
.gitmodules
  [submodule "vendor/oxide"]
    path = vendor/oxide
    url = https://github.com/<oxide-owner>/oxide.git
    branch = main
    update = none      # explicit `git submodule update` only — no auto-fetch
    ignore = dirty     # local builds in vendor/oxide don't pollute `git status`
```

Pinning to a SHA (not a branch tip) is enforced by `update = none` in
`.gitmodules` plus a CI check that runs `git submodule status` and fails if
the submodule HEAD differs from the recorded SHA. Bumping oxide is always
an explicit PR.

The submodule includes oxide's own nested `aztec_packages` submodule — when
cloning, `git submodule update --init --recursive` is required, and the
project-level `setup.sh` (or `pnpm setup` script) does this for new
contributors.

### 3.1 What gets vendored — used directly

| Path inside `vendor/oxide/`                                         | Used by obsidion as                                                         |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `yarn-project/tee/src/oxide/content_hash.ts`                        | Sole TS hash module (re-exported from `@obsidion/l1-bridge`).               |
| `yarn-project/tee/src/oxide/digest.ts`                              | TEE digest helpers for the withdraw attestation flow.                       |
| `yarn-project/tee/scripts/emit-parity-vectors.mjs`                  | Source for `oxide-parity.vectors.json`; invoked by an in-repo regen script. |
| `l1-contracts/src/oxide/TEEPortal.sol`                              | The L1 portal contract; `StealthDeposit*` layers on top.                    |
| `l1-contracts/src/oxide/Caps.sol`                                   | Rate-limit base — `TEEPortal` inherits.                                     |
| `l1-contracts/src/oxide/IPredicate.sol` + `mocks/MockPredicate.sol` | Deposit gating; obsidion ships a real predicate implementation in Phase 5.  |
| `l1-contracts/src/oxide/lib/*.sol`                                  | Hash / Merkle / TEE-registration libraries — replace obsidion's duplicates. |
| `l1-contracts/src/oxide/interfaces/ITEEPortal.sol`                  | Portal interface; `IObsidionTokenPortal.sol` is deleted.                    |
| `noir-projects/asserted_token_contract/`                            | The L2 bridge Noir contract; replaces obsidion's `token_bridge`.            |
| `noir-projects/asserted_token_escape_door/`                         | (Optional, Phase 6) Frozen-archive recovery circuit.                        |

### 3.2 What stays obsidion — never vendored

Everything outside the cross-chain hash surface and the bridge contracts:

- `packages/l1-bridge/contracts/StealthDeposit*.sol` — obsidion-specific
  CREATE2 stealth-deposit factory layered on top of oxide's
  `TEEPortal.deposit`. The UX (funders sending to a pre-derived address)
  has no oxide counterpart.
- `packages/sdk/` — ergonomic façade, account contracts, paylink, identity
  registry, fee service. Oxide ships no SDK at this granularity.
- `packages/front-core/` — storage classes, HTTP services, hooks, deposit
  / withdrawal trackers. Obsidion-only.
- `packages/backend/{ens-gateway,bridge-relayer,paylinkStorage,...}` — the
  obsidion service stack. The relayer talks to a vendored portal but the
  relayer code itself stays in-tree.
- `packages/mobile/` — the entire React Native app and its `@aztec/*` forks.
- `packages/core/`, `packages/contracts/src/services/` — type leaves and
  artifact loaders.

### 3.3 Build wiring

Adding the submodule requires four pieces of build glue. Each is its own
small PR after Phase 0 lands:

| System        | Change                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Foundry**   | `packages/l1-bridge/foundry.toml` adds remappings: `@oxide/=../../vendor/oxide/l1-contracts/src/oxide/`, `@aztec/=../../vendor/oxide/aztec_packages/l1-contracts/src/`, `@oz/=../../vendor/oxide/l1-contracts/lib/openzeppelin-contracts/contracts/`, `@nitro-validator/=../../vendor/oxide/l1-contracts/lib/nitro-validator/src/`. The existing remappings (`@openzeppelin/contracts/=...`, `forge-std/=...`) point at obsidion's `lib/` and stay.  |
| **Nargo**     | Each obsidion Noir package that imports an oxide helper adds a `path = "../../../../vendor/oxide/noir-projects/<pkg>"` dep in its `Nargo.toml`. Aztec-nr pinning stays as is (obsidion's tagged GitHub dep) until both sides agree on a version; see §5.1.                                                                                                                                                                                           |
| **TS / pnpm** | `pnpm-workspace.yaml` adds `vendor/oxide/yarn-project/tee` (and any other oxide TS package consumed). The aztec_packages workspace nested *inside* `vendor/oxide` is **not** added — it would re-introduce duplicate `@aztec/*` packages and conflict with obsidion's mobile forks. Instead, oxide's TS packages are consumed via `peerDependencies` against obsidion's existing `@aztec/*` versions. Phase 0.4 validates the version compatibility. |
| **Codegen**   | `scripts/build_contracts.sh` learns to compile Noir contracts vendored under `vendor/oxide/noir-projects/`. The transform-artifact pipeline (`scripts/transform-artifact.js`) is unchanged — it operates on the compiled JSON. Output paths land under `packages/contracts/src/artifacts/` as today, named after the vendored contract (`AssertedTokenBridge.ts`).                                                                                   |

### 3.4 Repo-shape constraints

- **No symlinks** into `vendor/oxide/` from package source. All references
  go through the build-wired path (remappings, Nargo deps, pnpm workspace,
  `transform-artifact.js`). Symlinks survive Linux but break the Foundry +
  Hardhat caches on contributors' machines.
- **No edits inside `vendor/oxide/`** in any obsidion PR. If a fix is
  needed upstream, it ships as an oxide PR and a separate obsidion PR
  bumps the pinned SHA. CI enforces this by failing if the working tree
  inside the submodule is dirty.
- **License**: oxide files retain their Apache-2.0 SPDX headers. The
  top-level `LICENSE` / `NOTICE` in this repo gain a "third-party
  components" section referencing `vendor/oxide`.

## 4. What stays obsidion-specific

(See §3.2 for the full list.) The two surfaces worth calling out:

### 4.1 `StealthDeposit` factory

Funders send tokens to a deterministic CREATE2 address; the constructor
sweeps the balance into `TEEPortal.deposit(recipientHash, balance, "")`.
This UX has no oxide counterpart. After integration:

- `StealthDeposit.sol` continues to call `IPortal(_portal).deposit(...)`,
  where `IPortal` is `vendor/oxide`'s `ITEEPortal`.
- `StealthDepositFactory.sol` is unchanged.
- `OxidePortalParity.t.sol` continues to assert obsidion's portal address
  (post-integration: the deployed `TEEPortal`) exposes the expected
  selectors and events. The test source moves to assert *against* vendored
  artifacts, but the assertions don't change.

### 4.2 SDK / mobile ergonomic types

`TokenBridgeService`, `TokenService`, and the React-Native fork stack speak
`recipientHash` / `sharedSecret` / `stealthTag` as TypeScript-side names.
None of those names ship into the cross-chain hash bytes — the byte layout
is fully owned by the vendored `content_hash.ts`. Renames in the SDK
remain free moves.

## 5. Deferred — match oxide later, not now

The predecessor plan listed five interface seams (TEE-attested withdraw,
`consume_signer_registration`, `IPredicate` gate, `Caps`, frozen-archive
recovery, escape-door). This plan **adopts** four of them and explicitly
defers one. The seams left in obsidion remain intact and continue to
accept empty-bytes placeholders until the corresponding phase lands.

| Feature                                       | Status after this plan              | Notes                                                                                           |
| --------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| TEE-attested `withdraw`                       | **Adopted in Phase 4.**             | Real attestation source + signer onboarding.                                                    |
| `consume_signer_registration`                 | **Adopted in Phase 3.**             | Body comes from oxide's `AssertedTokenContract`.                                                |
| `IPredicate` gate                             | **Adopted in Phase 5.**             | Obsidion ships a real predicate; mocks live in `vendor/oxide` and are referenced by tests only. |
| `Caps` rate limiting                          | **Adopted in Phase 5.**             | Obsidion picks initial cap values; `TEEPortal` inherits `Caps` directly.                        |
| `AssertedNote` (Schnorr-embedded note)        | **Adopted in Phase 3.**             | Internal note format moves from `UintNote` → oxide's `AssertedNote`.                            |
| Frozen-archive recovery + escape-door circuit | **Deferred to Phase 6 (optional).** | Standalone subsystems; not required for the main flow.                                          |

### 5.1 Aztec-nr / aztec-packages version reconciliation

This is the single largest cross-cutting risk. Obsidion pins
`v4.3.0-nightly.20260421` of `aztec-packages` everywhere
(`@aztec/*` npm packages, Noir `aztec-nr` git dep, mobile forks). Oxide's
nested `aztec_packages/` submodule may pin a different SHA. Two
possibilities at Phase 0:

1. **Versions match** — proceed; nested submodule is the same code.
2. **Versions diverge** — Phase 0 bumps one side. Obsidion's Aztec version
   is generally easier to move than oxide's, but the mobile build chain
   sets a floor. If the mobile forks can't follow oxide's version, the
   integration is paused until the floor lifts (or oxide rebases). This
   risk is called out as a Phase 0 exit criterion below.

## 6. Phased migration

Seven phases. Phase 0 is the submodule + wiring. Phases 1–3 dedupe
hash + L1 + L2 implementations against vendored code. Phases 4–5 wire
features that previously had only seams. Phase 6 is optional. Phase 7
formalizes upstream-sync.

### Phase 0 — Submodule + repo wiring

**Goal:** `vendor/oxide` is present, builds, and is reachable from every
build system that obsidion uses. Parity tests still pass; nothing has
been swapped yet.

#### 0.1 RED — write tests first

1. `scripts/check-submodule.test.ts` (Vitest, run in CI bootstrap) — asserts
   `vendor/oxide` exists at the expected SHA, the nested
   `vendor/oxide/aztec_packages/` is checked out, and `git submodule status`
   reports clean.
2. `packages/l1-bridge/test/oxide-vendor-resolves.test.ts` — imports
   `content_hash.ts` from a vendored relative path and asserts the import
   succeeds. Initially fails because pnpm workspace doesn't know about
   `vendor/oxide/yarn-project/tee`.
3. `packages/l1-bridge/test/foundry-remap.t.sol` — a one-liner Forge test
   that `import {Hash} from "@aztec/core/libraries/crypto/Hash.sol"`. Fails
   on `main` because the remapping doesn't exist yet.
4. A Noir compile smoke test driven by `scripts/build_contracts.sh` that
   builds `vendor/oxide/noir-projects/asserted_token_contract` without
   linking it into anything obsidion-side yet.

#### 0.2 GREEN — minimal wiring

| Change                                                                                       | Files                                              |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Add the submodule (`.gitmodules`, initial SHA).                                              | repo root                                          |
| Foundry remappings (§3.3 row 1).                                                             | `packages/l1-bridge/foundry.toml`                  |
| Nargo path-prep — no consumer deps yet; just confirm a vendored package compiles standalone. | `scripts/build_contracts.sh`                       |
| pnpm workspace inclusion (§3.3 row 3).                                                       | `pnpm-workspace.yaml`                              |
| Bootstrap doc: how to clone with submodules; how to bump the pin.                            | `docs/plans/oxide-integration.md` cross-references |
| CI: bootstrap step runs `git submodule update --init --recursive` and a SHA-pin check.       | `.github/workflows/*`                              |

#### 0.3 REFACTOR

Walk every Foundry remapping conflict. The vendored OZ is at a different
path than obsidion's `packages/l1-bridge/lib/openzeppelin-contracts/`; both
must be reachable without crossing imports. Two options:

1. Distinct remap prefixes (`@oz/` for vendored, `@openzeppelin/` for
   obsidion-side legacy). Pick this — it's the smallest blast radius.
2. Collapse onto one OZ checkout. Tempting but couples version bumps; defer.

#### 0.4 Done-when

- `pnpm install` from a clean clone (with `--recurse-submodules`) succeeds.
- `pnpm build` succeeds with no obsidion-side code changes.
- `pnpm test` runs the existing parity suite green.
- The `aztec-packages` version reconciliation (§5.1) is resolved or the
  plan pauses.

### Phase 1 — Hash libraries: single source of truth

**Goal:** delete obsidion's hash implementations. Every cross-impl hash
runs through vendored code.

#### 1.1 RED — write tests first

1. `packages/l1-bridge/test/oxide-parity.test.ts` (existing) — patch its
   imports to pull `computeStealthTag` / `computeStealthRecipientHash` /
   `computeClaimContentHash` / `computeWithdrawContentHash` /
   `computeRegisterSignerContentHash` from
   `vendor/oxide/yarn-project/tee/src/oxide/content_hash.ts`. Initially
   fails: re-exports from `@obsidion/l1-bridge` don't resolve to vendored
   code yet.
2. `oxide-parity-drift.test.ts` (existing) — point the fixture-provenance
   assertions at `vendor/oxide/yarn-project/tee/...`. Should still pass
   against the existing JSON; failure means the regen script will need
   work in Phase 1.3.
3. A Noir compile assertion that
   `packages/contracts/contracts/token_bridge/src/content_hash.nr` is
   either deleted or reduced to a stub `pub use ::asserted_token_contract::content_hash::*;`.

#### 1.2 GREEN — minimal replacement

| Action                                                                                                                                                                                                                | Files                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Delete `packages/l1-bridge/src/hash.ts`.                                                                                                                                                                              | l1-bridge                         |
| Re-export the vendored TS hash module from `@obsidion/l1-bridge` so SDK / front-core / relayer call sites don't move.                                                                                                 | `packages/l1-bridge/src/index.ts` |
| Delete `packages/contracts/contracts/token_bridge/src/content_hash.nr`. Add the vendored package as a Nargo dep on `asserted_token_contract` and update the `use` lines in `main.nr` to point at the vendored module. | contracts                         |
| Delete `packages/l1-bridge/contracts/OxideHash.sol`. Update `ObsidionTokenPortal.sol` (still in-tree at this stage) to import the vendored library directly via the `@oxide/lib/...` remap.                           | l1-bridge                         |
| Replace the JSON regen script invocation path in `scripts/regen-oxide-parity-vectors.sh` with `vendor/oxide/yarn-project/tee/scripts/emit-parity-vectors.mjs`.                                                        | scripts                           |

#### 1.3 REFACTOR

Confirm there's no remaining obsidion-side file that defines a hash. Grep
for `sha256ToField` and `keccak256` invocations in `packages/`; any hit
outside a parity test or a thin call-site wrapper is a bug.

Bump the digest in `oxide-parity-drift.test.ts` if and only if oxide's
upstream regen script produces different JSON. The point of the digest
gate is that bumping requires deliberate review — don't auto-bump.

#### 1.4 Done-when

- `git ls-files | grep -E "(hash\.ts|content_hash\.nr|OxideHash\.sol)"`
  returns nothing in obsidion source dirs.
- Parity suite runs against vendored sources and stays green.
- `oxide-parity-drift.test.ts` provenance assertions point at `vendor/oxide`.

### Phase 2 — L1 portal: adopt `TEEPortal`

**Goal:** the deployed L1 portal IS `vendor/oxide/l1-contracts/src/oxide/TEEPortal.sol`.
`ObsidionTokenPortal.sol` is deleted. `StealthDeposit*` retargets to the
vendored interface.

#### 2.1 RED — write tests first

1. `packages/l1-bridge/test/StealthDeposit.t.sol` — update to deploy a
   real `TEEPortal` (mocked `Caps` / `IPredicate` for unit tests) instead
   of the existing `MockPortal`. Assert `StealthDeposit` constructor calls
   `TEEPortal.deposit(recipientHash, balance, "")` and the on-chain
   `Deposit` event matches.
2. `packages/l1-bridge/test/OxidePortalParity.t.sol` — flip from
   "compare obsidion to oxide selectors" to "deploy `TEEPortal` and
   assert its selectors / events directly." The assertion values don't
   change; the contract under test does.
3. `packages/backend/bridge-relayer/test/create2flow.test.ts` — drives
   `TEEPortal` end-to-end. Replaces the existing Anvil setup of
   `ObsidionTokenPortal`.

#### 2.2 GREEN — minimal swap

| Action                                                                                                                                                                    | Files          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Delete `packages/l1-bridge/contracts/ObsidionTokenPortal.sol`.                                                                                                            | l1-bridge      |
| Delete `packages/l1-bridge/contracts/interfaces/IObsidionTokenPortal.sol`.                                                                                                | l1-bridge      |
| `StealthDeposit.sol` switches its import from `IObsidionTokenPortal` to `vendor/oxide`'s `ITEEPortal` (via `@oxide/interfaces/ITEEPortal.sol`).                           | l1-bridge      |
| `packages/l1-bridge/src/contracts/index.ts` exports the ABI generated by Forge from `TEEPortal.json` (not the hand-rolled one).                                           | l1-bridge      |
| Relayer deploy scripts (`packages/backend/bridge-relayer/src/deploy*.ts`, anvil setup) deploy `TEEPortal` directly.                                                       | bridge-relayer |
| Any obsidion-side wrapper that re-exports `ObsidionTokenPortalAbi` keeps the symbol name and just points it at the new ABI under the hood; SDK call sites stay unchanged. | l1-bridge      |

#### 2.3 REFACTOR

Coverage check on `packages/l1-bridge/contracts/` (Forge `--coverage`).
The only contracts in-tree should be `StealthDeposit.sol` and
`StealthDepositFactory.sol`. Coverage gate ≥ 80% line + branch.

#### 2.4 Done-when

- Forge tests under `packages/l1-bridge/test/*.t.sol` exercise vendored
  `TEEPortal` directly.
- `git grep "ObsidionTokenPortal"` returns no source matches (test fixtures
  may retain string assertions on selectors / topics).
- `OxidePortalParity.t.sol` still asserts the on-chain shape, now against
  vendored code — failure mode is "TEEPortal changed shape upstream," not
  "obsidion drifted."

### Phase 3 — L2 bridge: adopt `AssertedTokenContract`

**Goal:** the deployed L2 bridge IS oxide's `asserted_token_contract`.
Obsidion's `token_bridge/` Noir package is deleted. Internal note format
swaps from `UintNote` to `AssertedNote`.

This is the riskiest phase. `AssertedNote` carries an embedded Grumpkin
Schnorr signature; the SDK's note-construction path changes shape and
proving costs change measurably.

#### 3.1 RED — write tests first

1. `packages/contracts/test/tokenBridge/bridge-abi.test.ts` (existing) —
   point the artifact loader at the vendored
   `asserted_token_contract` output. The function and storage assertions
   stay; the contract name in the artifact changes.
2. `packages/sdk/test/integration/asserted-note-mint.test.ts` (new,
   sandbox) — drives a full `claim` against vendored code and asserts the
   resulting note shape matches `AssertedNote`. Initially fails because
   the SDK's `TokenBridgeService` constructs notes the obsidion way.
3. Proving-cost regression test — a small benchmark that the mobile
   build's proving harness can complete a `claim` within the existing
   timeout. If `AssertedNote` blows the budget, this fails loudly before
   user-visible regressions.

#### 3.2 GREEN — minimal swap

| Action                                                                                                                                                                                                                                                                                 | Files     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Delete `packages/contracts/contracts/token_bridge/`.                                                                                                                                                                                                                                   | contracts |
| `scripts/build_contracts.sh` learns to build `vendor/oxide/noir-projects/asserted_token_contract` and emit `AssertedTokenContract.ts` to `packages/contracts/src/artifacts/`.                                                                                                          | scripts   |
| `packages/contracts/src/services/utils.ts` updates the artifact map: `obsidionTokenBridge` → `assertedToken`. Symbolic name `ObsidionTokenBridgeContract` is retained in the SDK as a re-export alias to minimize call-site churn.                                                     | contracts |
| `packages/sdk/src/services/TokenBridgeService.ts` updates note-construction calls — `transfer` / `withdraw` / `claim` paths now produce `AssertedNote`-shape inputs. The L2 contract enforces Schnorr-signature embedding; the SDK signs locally before submission.                    | sdk       |
| `packages/sdk/src/services/TokenService.ts` continues to wrap balance / transfer; internally calls `AssertedTokenContract`.                                                                                                                                                            | sdk       |
| Mobile fork chain (`packages/mobile/aztec/`, `packages/mobile/obsidion/sdk-mobile/`) — if `AssertedNote` requires Grumpkin Schnorr signing in a place the JSI prover doesn't currently support, a follow-up patch lands first. Phase 0 surfaces this risk; Phase 3 RED tests catch it. | mobile    |

#### 3.3 REFACTOR

Coverage on the SDK ≥ 80% line + branch (post-swap). The note-construction
path is the easiest place for an integration miss to hide; require unit
tests for every code path that builds an `AssertedNote`.

Sandbox-level integration test from the predecessor plan (E2E claim →
transfer → withdraw) re-runs against vendored bridge.

#### 3.4 Done-when

- `vendor/oxide/noir-projects/asserted_token_contract` is the only L2
  bridge artifact in the codegen output.
- ABI diff between obsidion's pre-integration `ObsidionTokenBridge.json`
  and the vendored `AssertedTokenContract.json` shows only the documented
  internal-note changes; the user-facing function set in §3.2 of the
  predecessor plan is unchanged.
- Sandbox E2E green. Mobile proving completes within budget.

### Phase 4 — TEE attestation

**Goal:** the relayer passes a real `_teeSignature` to
`TEEPortal.withdraw`, sourced from a TEE service rather than empty bytes.

The predecessor plan plumbed `"0x"` end-to-end through the relayer; the
call shape is already correct. This phase wires the real signer.

#### 4.1 RED — write tests first

1. Relayer test that, given a mock TEE-signed digest, calls
   `TEEPortal.withdraw(..., teeSig)` and the on-chain verification path
   passes. Initially fails because the signer wiring is mock-only.
2. Sandbox test: an end-to-end withdraw runs against a local TEE-enclave
   stub. `vendor/oxide/yarn-project/tee-local/` exposes a programmatic
   enclave we can drive from Vitest.
3. Integration test asserting the signer-registration flow (Phase 3
   adopted the L2 receiver; Phase 4 adds the L1 message origination).

#### 4.2 GREEN — wire the signer

| Action                                                                                                                                                                                                                                               | Files                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `packages/backend/bridge-relayer/src/TEESignerClient.ts` (new) — talks to a configured TEE attestation endpoint, returns signed digests for withdraws. The endpoint URL is environment-config; local dev uses `vendor/oxide/yarn-project/tee-local`. | bridge-relayer                 |
| `L1Withdrawer.ts` swaps the hard-coded `"0x"` for a `TEESignerClient.sign(digest)` call.                                                                                                                                                             | bridge-relayer                 |
| `packages/backend/bridge-relayer/src/index.ts` reads `TEE_ATTESTATION_URL` from env at startup; missing config in production is fatal.                                                                                                               | bridge-relayer                 |
| Signer-registration: a relayer-side script invokes `TEEPortal.addTee(...)` and the L1→L2 message lands in the L2 bridge's `consume_signer_registration`. Both contracts are vendored at this point.                                                  | bridge-relayer, scripts        |
| Operational doc covering signer onboarding, key rotation, and incident response.                                                                                                                                                                     | `docs/operations/tee.md` (new) |

#### 4.3 REFACTOR

Coverage on `bridge-relayer` ≥ 80%, with attention to the failure paths
(TEE service down, signature rejection, signer not registered).

#### 4.4 Done-when

- Sandbox + local-tee end-to-end withdraw passes with real signatures.
- A signer-registration cycle (`addTee` → message → `consume_signer_registration`)
  completes against vendored contracts.
- `docs/operations/tee.md` covers onboarding + rotation.

### Phase 5 — `IPredicate` + `Caps`

**Goal:** real deposit gating + rate limiting. The predicate is an
obsidion-side allowlist (or whatever policy product wants); `Caps` values
are obsidion-configured but enforced by the vendored portal.

#### 5.1 RED — write tests first

1. `packages/l1-bridge/test/predicate.t.sol` — deploys obsidion's real
   predicate (a stand-in until product spec lands; allowlist by default)
   and asserts deposits from disallowed senders revert with the right
   selector.
2. Relayer test: `StealthDeposit` constructor with an allowlist hit
   succeeds; with a miss reverts cleanly and the deposit address is
   refundable.
3. `Caps` configuration test: configure a low daily cap, exercise the
   limit, assert subsequent deposits revert.

#### 5.2 GREEN — wire the gates

| Action                                                                                                                                                                                        | Files                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `packages/l1-bridge/contracts/ObsidionPredicate.sol` (new) — obsidion's `IPredicate` implementation. Initial body: allowlist mapping owned by an admin.                                       | l1-bridge             |
| Portal deployment passes the real predicate address instead of `MockPredicate`.                                                                                                               | bridge-relayer/deploy |
| `Caps` configuration: obsidion picks initial per-asset caps (USDC / DAI / WETH). Constants land in `packages/l1-bridge/src/constants.ts` with a comment pointing at the product decision doc. | l1-bridge             |
| `StealthDeposit` refund path: deposits that hit a predicate or cap revert before tokens leave the deposit address; the existing `recover()` path covers refunds. Verify under fuzz.           | l1-bridge             |

#### 5.3 REFACTOR

Coverage on the new `ObsidionPredicate` ≥ 80%; particular attention to
admin / role transitions and re-entrancy on the allowlist update path.

#### 5.4 Done-when

- Predicate hits + misses behave per spec under Forge + Anvil.
- Caps trip at the configured thresholds.
- Stealth-deposit refund flow handles predicate / cap reverts cleanly.

### Phase 6 — Frozen-archive + escape-door (optional)

**Goal:** adopt oxide's escape-door circuit so users can withdraw without
relayer cooperation in a frozen-archive scenario. This phase is gated on
product priority — it adds substantial UI surface and a separate verifier
contract.

#### 6.1 Outline

- Vendor `asserted_token_escape_door` and the corresponding L1 verifier
  contract.
- SDK adds an `EscapeDoorService` that drives the user-direct withdraw.
- Mobile UI surfaces a "Recover funds" flow.
- Relayer + gateway are aware of the frozen-archive state but don't
  participate in the escape path.

Detailed sub-phases mirror Phases 2–4: a vendored Noir circuit, a vendored
L1 verifier, an SDK service, and UI. Defer the full breakdown until Phase
5 lands and product confirms scope.

### Phase 7 — Upstream-sync workflow

**Goal:** bumping the oxide submodule is routine, reviewable, and
non-breaking.

#### 7.1 What lands

- `scripts/bump-oxide.sh` — fetches the latest oxide `main`, updates
  `.gitmodules`, regenerates parity vectors, runs the full test suite, and
  surfaces any drift in the digest gate of `oxide-parity-drift.test.ts`.
- CI job that runs weekly against `vendor/oxide` HEAD (no commit), posts
  to Slack if the parity suite breaks. Early-warning, not a blocker.
- `docs/operations/oxide-sync.md` — checklist for handling an upstream
  hash-layout change (rare but plan-of-record).

#### 7.2 Done-when

- A dry-run bump produces a clean PR diff.
- The drift gate catches a synthetic upstream change in CI.
- The sync doc covers both "no-op cosmetic change" and "real hash layout
  change" paths.

## 7. Verification

Cross-cutting checks that re-run at every phase boundary:

1. **Parity vectors green.** `oxide-parity.test.ts`,
   `oxide-parity-drift.test.ts`, `parity_tests.nr`, and
   `OxideHashParity.t.sol` all pass. Post-Phase 1, "obsidion's hash"
   means "vendored hash via re-export."

2. **ABI diff.** After each contract phase, compare the deployed contract
   ABI against `vendor/oxide`'s. Zero divergence on functions / events;
   any divergence indicates a build wiring bug.

3. **Codegen parity.** The Noir artifact under
   `packages/contracts/src/artifacts/AssertedTokenContract.ts` matches
   the Nargo build output of `vendor/oxide/noir-projects/asserted_token_contract`.

4. **End-to-end deposit → claim → transfer → withdraw.** Runs against the
   sandbox at every phase boundary. Post-Phase 4 includes a real
   `_teeSignature`. Post-Phase 5 includes a predicate gate hit.

5. **Coverage gate.** Each package touched in a phase reports ≥ 80%
   line + branch coverage. Bumps land with the phase, not after.

6. **Mobile build.** `pnpm build:all` from `packages/mobile/wallet-mobile`
   succeeds, and the proving harness completes a `claim` within budget.
   This is the canary for `AssertedNote` performance regressions.

7. **Submodule pin check.** CI runs `git submodule status` and fails if
   the recorded SHA differs from the working tree. Combined with the
   "no edits inside `vendor/oxide`" rule, this rules out drift.

## 8. Resolved design decisions

### 8.1 Submodule vs. subtree vs. npm-pin — **submodule** (option A)

Submodule preserves provenance, supports nested submodules (oxide's own
`aztec_packages`), and keeps the obsidion repo small. Subtree merges
oxide into our history (large repo, lossy provenance). npm-pin works for
TS but doesn't cover Solidity or Noir without significant glue. Cost:
contributors need `git submodule update --init --recursive` once;
covered by `pnpm setup`.

### 8.2 Vendor location — **`vendor/oxide/`** (option A)

`vendor/` is the de-facto naming convention for vendored third-party
sources. `external/` and `submodules/` are alternatives but less common
in the TS/Foundry world. `oxide/` at repo root reads like a workspace
package, which is misleading.

### 8.3 Mobile fork compatibility — **block on it** (option A)

If `AssertedNote` requires JSI prover features that the mobile forks
don't expose, Phase 3 pauses until the fork chain catches up. We don't
maintain a parallel "obsidion-flavored" L2 bridge with a different note
format just to unblock the mobile build — that's exactly the kind of
duplicate this plan exists to eliminate.

### 8.4 Predicate policy — **allowlist initially, swap freely later** (option B)

`ObsidionPredicate` ships with an admin-managed allowlist as the v1
policy. Real product policy (e.g. zkPassport-gated, attestation-driven)
lands as a follow-up swap — the `IPredicate` interface is fixed, so the
swap is a single contract redeploy + config update.

### 8.5 Escape-door scope — **defer to Phase 6 (optional)** (option C)

Not required for the main flow. Lands when product calls for it; the
plan reserves the integration shape so it doesn't get rewritten.

### 8.6 Submodule update cadence — **explicit-PR only** (option A)

Auto-bumping the submodule via Dependabot / Renovate is tempting but
brittle: oxide can ship a hash-layout change that requires obsidion-side
follow-up. Weekly drift-detect job (§7.1) surfaces upstream changes for
review; bumps are human-authored PRs.

## 9. Out-of-scope (explicitly)

- Forking oxide and maintaining a long-lived branch. Bumps are SHA-pinned
  PRs against upstream `main`.
- Rewriting obsidion-specific subsystems (paylink, identity, fees,
  sender-discovery) to "match oxide" — these have no oxide counterpart.
- Mobile UI changes beyond what `AssertedNote` integration requires.
- Auto-bumping the submodule. Every bump is a deliberate PR.
- Vendoring oxide's enclave runtime (`vendor/oxide/enclave/`) into the
  obsidion build chain. The enclave is operated as an external service;
  obsidion talks to it over HTTP (Phase 4).

Each of these is a separate, well-scoped follow-up. The purpose of this
plan is to make obsidion a thin layer on top of oxide for the
cross-chain surface, freeing future bridge work to land upstream first
and propagate via submodule bump.
