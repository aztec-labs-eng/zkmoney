# Aztec v5 migration handoff

Goal: get `packages/sdk/test/token/token.test.ts` running under
`@aztec/* v5.0.0-nightly.20260521`. The Mac sandbox crashes on v5
(`aztec start --local-network` exits with 138 mid-startup), so this
needs to continue on Linux.

All changes are uncommitted, staged in the working tree. **Do not
commit; the user reviews and commits.**

## Where I left off

Builds clean. Sandbox doesn't run on macOS (v5 bug — `aztec start
--local-network` SIGTRAPs/exits 138 after producing the initial
account block). On Linux: clone, `pnpm install`, `bash
scripts/build_contracts.sh`, start sandbox, then
`USE_LOCAL_ARTIFACT=true pnpm test test/token/token.test.ts` from
`packages/sdk`. Address-registry server must be running on :8082
(`cd packages/backend/address-registry && npx ts-node serve.ts`).

## What's done

### Versions

- `@aztec/* → v5.0.0-nightly.20260521` (via `pnpm bump` —
  `scripts/update_versions.sh`).
- `aztec-up use 5.0.0-nightly.20260521` for the CLI.
- Noir lib bumps (matched against `~/Repos/aztec-kit` v5):
  - `schnorr v0.2.0 → v0.4.0` in
    `packages/contracts/contracts/libs/fpc/Nargo.toml`.
  - All other 3rd-party libs (sha256, poseidon, ecdsa, date) left at
    their existing tags — aztec-kit's v5 contracts don't use newer
    versions of these.

### Noir recursive-verifier proof size

v5 renamed `RECURSIVE_PROOF_LENGTH = 410` (non-ZK) and added
`RECURSIVE_ZK_PROOF_LENGTH = 458` (ZK, identifier 6). All our
recursive verifier contracts use `HONK_IDENTIFIER = 6`, so
`PROOF_SIZE` must be **458** (was 500 in v4).

Updated in:

- [packages/contracts/contracts/paylink/paylink_zkp_name/src/types.nr](packages/contracts/contracts/paylink/paylink_zkp_name/src/types.nr)
- [packages/contracts/contracts/paylink/paylink_email/src/main.nr](packages/contracts/contracts/paylink/paylink_email/src/main.nr)
- [packages/contracts/contracts/identity_registry/src/types.nr](packages/contracts/contracts/identity_registry/src/types.nr)
- [packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr](packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr)

### Noir contract attribute fix

`identity_registry/src/main.nr`: added `pub` to `contract
IdentityRegistry { ... }` (was the only contract missing it). All
others already had `pub contract`.

### Compile status (last `bash scripts/build_contracts.sh`)

Compiling clean (in order):
- wonderland_token, email_registry, deposit, paylink_direct,
  paylink_twitter, paylink_email, paylink_zkp_name, obsidion_token,
  identity_registry, token_bridge, alpha_account_test, alpha_account,
  alpha_account_simulated.

Compiling with errors (NOT required by token test, fix later):
- **obsidion_fpc**: depends on `libs/fpc/src/lib.nr` which calls
  `schnorr::assert_valid_signature(pubkey, sig, msg)`. v0.4.0
  schnorr API changed:
  - `signature` param is now `(EmbeddedCurveScalar,
    EmbeddedCurveScalar)`, was `[u8; 64]`.
  - `message` param is now `Field`, was `[u8; 32]`.
- **sponsor_fpc**: not yet retried; was failing during VK derivation
  before (`Honk proof size mismatch`). Worth a clean recompile after
  the PROOF_SIZE bumps.
- **app_attest_chain** (circuit): emits Brillig-soundness warnings
  from the upstream `zkpassport/sha512` dep; non-fatal (build script
  prints `All contracts built successfully!` at the end).

### v5 SDK breakages — fixed

1. **`AztecNode.getBlockHeader` removed**. v5 has `getBlockData(...)`
   for header-only lookup or `pxe.getSyncedBlockHeader()` for the
   synced tip.
   - [packages/sdk/src/obsidion/ObsidionWallet.ts:670-680](packages/sdk/src/obsidion/ObsidionWallet.ts#L670)
     — replaced the try/catch fallback with `await
     this.pxe.getSyncedBlockHeader()` (matching v5 `BaseWallet`).
   - [packages/sdk/src/services/PaylinkService.ts:637-643](packages/sdk/src/services/PaylinkService.ts#L637)
     — `node.getBlockHeader(n)` → `node.getBlockData(n)` (returns
     `{ header, ... }`); read timestamp off `blockData.header.globalVariables.timestamp`.

2. **`ContractOverrides` shape**: v5 drops the `artifact` field. Now
   `{ instance: ContractInstanceWithAddress }`. The artifact must be
   pre-registered with PXE via `registerContractClass` (we already do
   that in `initStubClasses`).
   - [packages/sdk/src/obsidion/ObsidionWallet.ts:2383-2395](packages/sdk/src/obsidion/ObsidionWallet.ts#L2383)
     — dropped `artifact: stubArtifact` from the contract override.
     `stubArtifact` is still kept in the map to validate the type tag
     (touched with `void stubArtifact` to silence the lint).
   - Same file, `new SimulationOverrides(contracts)` →
     `new SimulationOverrides({ contracts })` — v5 constructor takes
     an options object, not the contracts record directly.

3. **`BatchCall.simulate` return shape**: in v5 it returns
   `{ result: results, offchainEffects, offchainMessages }` (wrapped),
   not the array directly like v4.3.0-rc.1 did. Reverted my v4 fix.
   - [packages/sdk/src/services/TokenService.ts:154-167](packages/sdk/src/services/TokenService.ts#L154)
     — `const batchResult = await batch.simulate({...})`, then
     `const [nameRes, symbolRes, decimalsRes] = batchResult.result`.
     Each entry is `{ result: <decoded>, offchainEffects, offchainMessages }`.

### Known v5 gotchas

- **Stale artifacts hide breakage.** `aztec compile` skips work when
  it doesn't detect source changes (`No source changes detected,
  skipping compilation.`). If a previous VK derivation failed
  mid-flight, the cached JSON can be a half-baked v4-shaped artifact.
  Symptom: codegen produces `__aztec_nr_internals__verify_zkID`-style
  prefixes on public methods (these are internal-only names from v5's
  `process_functions` macro; the user-facing wrappers should appear
  un-prefixed). Fix: `rm -rf <contract>/target <contract>/codegenCache.json`
  then recompile. Same on the `packages/contracts/src/artifacts/`
  output side if `transform-artifact.js` ran against a stale JSON.

- **Backend deps:** `@aztec/pxe@5` install warns about a missing
  `dest/bin/index.js` symlink target. Harmless for tests (pnpm
  install still finishes "Done").

## What's left for the token test

1. **Run on Linux** — the local Mac sandbox blocker.
2. Start aztec sandbox: `aztec start --local-network`. Wait for
   the `Initial Accounts:` block in its logs.
3. Start address-registry server (port 8082):
   `cd packages/backend/address-registry && npx ts-node serve.ts &`.
4. Run the test:
   `cd packages/sdk && USE_LOCAL_ARTIFACT=true pnpm test
   test/token/token.test.ts`.

Expected: 13/13 pass (same set that passed on v4.3.0-rc.1 with the
last commit `2b08430c5`).

## What I haven't touched (deliberately)

- IdentityRegistryService — failed to typecheck against an old
  stale artifact (the `__aztec_nr_internals__` prefix issue). Clean
  recompile of `identity_registry` made the artifact correct; tsc on
  the SDK passes. No code change needed there.
- obsidion_fpc / libs/fpc / sponsor_fpc — schnorr API migration is
  follow-up work (separate from the token-test goal).
- alpha account tests — not run yet under v5; only `token.test.ts`
  is the immediate goal.
- The `paylink_email` recursive verifier may still need an additional
  size update beyond PROOF_SIZE if it embeds vkey/proof bytes elsewhere.
  It compiles clean now, so probably fine.

## Working-tree files modified

48 files (see `git diff --stat`). The substantive ones:

- All `Nargo.toml` files — `v4.3.0-rc.1 → v5.0.0-nightly.20260521`.
- All TS `package.json` files — same.
- `packages/contracts/contracts/libs/fpc/Nargo.toml` — schnorr
  `v0.2.0 → v0.4.0`.
- `packages/contracts/contracts/identity_registry/src/main.nr` —
  added `pub` to the contract declaration.
- `packages/contracts/contracts/identity_registry/src/types.nr`,
  `paylink_email/src/main.nr`, `paylink_zkp_name/src/types.nr`,
  `fee_paying/obsidion_fpc/src/main.nr` — `PROOF_SIZE: u32 = 500 → 458`.
- `packages/sdk/src/obsidion/ObsidionWallet.ts` — getBlockHeader and
  SimulationOverrides fixes.
- `packages/sdk/src/services/PaylinkService.ts` — getBlockData.
- `packages/sdk/src/services/TokenService.ts` — BatchCall.simulate
  re-wrap.
- `packages/core/src/constants/index.ts` — auto-updated
  `APP_ATTEST_VK_BASE64` by the build script.
- `pnpm-lock.yaml` — regenerated for v5 deps.

## Reference

- Aztec-kit v5 contracts:
  `~/Repos/aztec-kit/packages/contracts/aztec/noir/*/Nargo.toml`
- Aztec-kit v5 embedded wallet (for stub patterns,
  registerContractClass usage):
  `~/Repos/aztec-kit/packages/embedded-wallet/src/embedded-wallet.ts`
- v5 BaseWallet.simulateTx upstream reference:
  `node_modules/.pnpm/@aztec+wallet-sdk@5*/.../base-wallet/base_wallet.js`
- v5 `RECURSIVE_PROOF_LENGTH` / `RECURSIVE_ZK_PROOF_LENGTH`:
  `~/nargo/github.com/AztecProtocol/aztec-packages/v5.0.0-nightly.20260521/barretenberg/noir/bb_proof_verification/src/lib.nr`
