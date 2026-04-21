# Aztec Version Bump: v4.1.0-rc.4 → v4.3.0-nightly.20260421

Working notes and status for the in-progress upgrade. Excludes mobile and pxe workspaces — those are handled in follow-up bumps.

## TL;DR

All alpha-branch contracts compile with the new toolchain (14 of 14 active contracts).
Deprecated contracts (`account_modules/`, `account/`, `email_registry/`, `paylink/paylink_email/`) are excluded from the build.
Backend TypeScript has residual v4.3.0 SDK API drift that still needs to be resolved before `pnpm build` is green.

## Root cause of the initial failure

Running `pnpm bump` appeared to succeed but the next `pnpm build-contracts` blew up with 1500+ "cannot find `self` in this scope" errors in `wonderland_token`. Misleading, because the contract sources were already on the v4.2.0+ syntax (`#[external("public")]`, `#[view]`, etc.). The real problem:

- `scripts/update_versions.sh` globbed `find packages/sdk -name 'Nargo.toml'` — but no Nargo.toml files live under `packages/sdk/`. They're all under `packages/contracts/contracts/**`. The script silently updated zero Nargo.toml files.
- So after "bumping" we had an `aztec` CLI / nargo compiler at v4.3.0-nightly compiling against `aztec-nr` source still pinned at `tag = "v4.1.0-rc.4"` in every contract's Nargo.toml. Macro expansion went sideways and cascaded into thousands of noise errors.

## Changes landed

### Tooling

- **`scripts/update_versions.sh`** — point Nargo.toml glob at `packages/contracts/` instead of `packages/sdk/`. Skip `packages/mobile/**` and `packages/pxe/**` in the package.json pass so we don't clobber either workspace.
- **`scripts/build_contracts.sh`** — exclusion patterns now match path components (slash-bounded), so `-e account` no longer accidentally excludes `alpha_account` / `account_modules`. Matching was previously a bare substring check.
- **root `package.json`** — `update-versions` npm script rewritten so `--oldVersion` reflects the just-bumped version; ready for the next bump.
- **`packages/backend/ens-gateway/package.json`** — two deps were pinned as bare `"4.1.0-rc.4"` (no `v` prefix) and the script's `"$OLD_VERSION"` regex missed them; fixed manually.

### Version bumps

- **33 `Nargo.toml` files** — `tag = "v4.1.0-rc.4"` → `tag = "v4.3.0-nightly.20260421"` for `aztec`, `uint_note`, `balance_set`, `compressed_string`, `address_note`, `field_note`, `contract_instance_registry`, `public_checks`, etc. (All via the fixed update script.)
- **`noir-lang/poseidon`** — bumped `v0.1.1` → `v0.3.0` in 8 Nargo.toml files (`libs/jwt`, `libs/paylink_note`, `libs/att_verifier_lib`, `fee_paying/obsidion_fpc`, `paylink/paylink_direct`, `paylink/paylink_email`, `paylink/paylink_twitter`, `paylink/paylink_zkp_name`). v0.1.1 used a `RATE` comptime global that the new nargo rejects in runtime contexts.
- **`noir-lang/schnorr`** — bumped `v0.1.3` → `v0.2.0` in `libs/fpc/Nargo.toml`. v0.1.3 accesses `EmbeddedCurvePoint.is_infinite` as a struct field, which Noir dropped; v0.2.0 uses the `.is_infinite()` method instead.

### Vendored lib

- **`libs/noir_base64_vendor/`** — vendored `noir-lang/noir_base64` at commit `a721075bc895da21cbbf02ae833c3dea698c9495` (post-v0.4.2, includes the `u1` → `bool` fix that isn't tagged upstream yet). Only `alpha/alpha_account/Nargo.toml` points at it via `path = "../../libs/noir_base64_vendor"`.

  **Why a vendor and not `rev = ...`:** confirmed empirically that when a Nargo.toml git dep specifies both `tag` and `rev`, nargo fetches the tag's commit and silently ignores `rev`. Verified by clearing the cache, pinning `tag = "v0.4.2", rev = "a721075..."`, running compile, then checking `~/nargo/github.com/noir-lang/noir_base64/v0.4.2`'s HEAD — it was `d5e0f35` (the v0.4.2 tag commit), not `a721075`. Same pattern already in `libs/jwt/Nargo.toml`'s rsa line: its `rev = "48761ae..."` resolves to "0.9.1", but the cached checkout is the v0.10.0 tag commit. That `rev` is effectively dead code and can be dropped on cleanup. So for a commit that isn't tagged upstream, the options are vendor (chosen) or fork-and-self-tag.

### Contract source migrations (v4.2→v4.3 aztec-nr API drift)

- **`wonderland_token/src/main.nr`** — three `uint_note` API adjustments:
  - `UintNote::partial(to, storage_slot, ctx, to, completer)` → `UintNote::partial(to, ctx, to, completer)` — the `storage_slot` argument was removed from `partial()` (it's now only supplied at completion time).
  - `partial.complete(ctx, completer, amount)` → `partial.complete(ctx, completer, storage_slot, amount)`.
  - `partial.complete_from_private(ctx, completer, amount)` → `partial.complete_from_private(ctx, completer, storage_slot, amount)`.

- **`fee_paying/obsidion_fpc/src/main.nr`** — three `EmbeddedCurvePoint { x, y, is_infinite: false }` constructors had `is_infinite` stripped. Noir dropped the field from `EmbeddedCurvePoint` (and `Point` now wraps `EmbeddedCurvePoint` separately, see aztec-packages `noir-protocol-circuits/crates/types/src/point.nr`).

- **`alpha/lib/src/utils.nr`**:
  - `capsules::load(this_address, CAPSULE_SLOT)` → `capsules::load(this_address, CAPSULE_SLOT, this_address)` — the third `scope: AztecAddress` arg is now required on `aztec::oracle::capsules::load`.
  - `OvpkM { inner: ovpk_m_point }` → `OvpkM { inner: ovpk_m_point.into() }` — the `inner` field is now `Point` (not `EmbeddedCurvePoint`); same fix for `TpkM`. `impl From<EmbeddedCurvePoint> for Point` exists upstream so `.into()` works.

- **`alpha/alpha_account/src/main.nr` + `alpha/alpha_account_test/src/main.nr`** — `mark_as_initialized_private` is now `pub(crate)` and not exported. Replaced all imports and 4 call sites with `mark_as_initialized_from_private_initializer(self.context, false)` — the second arg says "don't auto-enqueue a public-nullifier emission", which is correct here because neither contract has public-external functions that perform init checks.

- **`deposit/Nargo.toml` + `deposit/src/main.nr`** — removed unused `poseidon` + `field_note` deps. Both were only referenced inside commented-out code, and poseidon v0.1.1 was dragging in macros that no longer compile.

- **`paylink_zkp_name/src/utils.nr:30`** — `let index_bits: [u1; N] = index.to_le_bits()` → `let index_bits: [bool; N] = index.to_le_bits()` + dropped the `== 1` coercion in the loop body. `u1` was removed from Noir.

## Current state

### Compiling cleanly

14 contracts (`pnpm build-contracts -e account_modules email_registry paylink_email account`):

- `wonderland_token`
- `obsidion_token`
- `deposit`
- `token_bridge`
- `paylink_direct`
- `paylink_twitter`
- `paylink_zkp_name`
- `identity_registry`
- `alpha_account`
- `alpha_account_test`
- `fpc_contract`
- `obsidion_fpc`
- `sponsor_fpc`
- `account_modules/interface` (when not excluded — trivial)

### Excluded by design

- `packages/contracts/contracts/account_modules/` — the module-based account system was replaced by `alpha/alpha_account` in the current alpha branch.
- `packages/contracts/contracts/account/` — legacy account contract, same replacement.
- `packages/contracts/contracts/email_registry/` — see blocker below.
- `packages/contracts/contracts/paylink/paylink_email/` — depends on `email_registry`, blocked transitively.

The `-e` flags in the build command encode these exclusions. They are not broken; they are intentionally dropped.

## Blockers for clean (unrestricted) compile

### 1. `email_registry` + `paylink/paylink_email`

Dep graph:

```
email_registry  ──►  libs/jwt  ──►  noir_rsa v0.10.0
                                 ├──  noir-bignum v0.9.2
                                 ├──  noir_string_search v0.3.3
                                 ├──  nodash v0.42.0
                                 ├──  noir-lang/sha256 v0.2.1
                                 ├──  poseidon v0.3.0          ← already bumped
                                 └──  noir_base64 v0.4.2       ← u1 issue (same as alpha_account)

paylink_email   ──►  email_registry   (blocked transitively)
```

Error groups observed when compiling `email_registry` against the new nargo:

| Error | Count | Source lib | Why |
|---|---|---|---|
| `` `u1` has been removed, use `bool` instead `` | 7 | `noir_base64 v0.4.2` | Noir dropped `u1`; `noir_base64` main has the fix at commit `a721075` but it is untagged upstream. |
| `UseUrlTable/UseURLTable/Pad has a type of error...` | 5 | `noir_base64 v0.4.2` | Follow-on from the `u1` generic param becoming a type error. |
| `Function expects 1 parameter but 2 were given` | 4 | `noir-bignum v0.9.2` (or `noir_rsa`) | An internal signature changed; call sites in the lib pass 2 args where the new signature wants 1. |
| `` Comptime global `RATE` used in non-comptime code `` | 3 | Transitive stale `poseidon v0.1.1` | `libs/jwt` is on `poseidon v0.3.0` but one of `sha256` / `bignum` / `rsa` still pins `poseidon = "=0.1.1"` in its own Nargo.toml, and that dep resolves first. |
| `No method named 'set_body' found for type 'FunctionDefinition'` | 1 | One of `bignum` / `string_search` / `nodash` | A Noir comptime reflection method was removed (matches the aztec-packages commit *"Remove Noir builtin comptime mutable methods from macros"* in the v4.1→v4.3 diff). Libraries that used it for macro code generation need rewrites. |
| `` `u1` removed `` + `IS_SHA512 has a type of error` | 4 | `noir-lang/sha256 v0.2.1` | Same `u1` / `bool` generic problem as `noir_base64`, plus a generic param `IS_SHA512` typed as `u1` that is now rejected. |

**Fix order (cheapest first):**

1. Point `libs/jwt/Nargo.toml`'s `base64 = ...` line at the existing `libs/noir_base64_vendor` via `path = "../noir_base64_vendor"`. One line, no new code. Kills the `u1` / `UseUrlTable` errors.
2. Bump `noir-lang/sha256` to the newest tag (currently v0.2.1 was the latest as of last check; if no new tag exists, vendor `main` the same way we did for base64).
3. Bump `noir-lang/noir-bignum` to a post-v0.9.2 tag that restores the signature. The `set_body` error likely clears with this bump too since bignum's macro code is the most likely user of the removed reflection API.
4. Bump `noir-lang/noir_string_search` and `olehmisar/nodash` to their latest tags.
5. Run `./scripts/build_contracts.sh -c email_registry`, iterate on whatever API drift appears in `libs/jwt`'s own source (shouldn't be much — `libs/jwt` is small).
6. Remove `email_registry` + `paylink_email` from the build-script exclusion list.

None of this is algorithmically hard; it's just N×(check-tag, bump, re-run) plus possibly N vendor operations. Expect 30–90 minutes depending on how many of the upstream libs already have tagged fixes.

### 2. Backend TypeScript typecheck

`cd packages/backend && pnpm build` fails with v4.3.0 SDK-level API drift:

- **`BaseWallet.simulateTx()` return type changed** from `TxSimulationResult` → `TxSimulationResultWithAppOffset` (adds `appCallOffset: number` + `getPrivateReturnValuesOfAppCall()`). Our custom `ObsidionWallet` in `src/obsidion/` still overrides `simulateTx` to return the old type. Affects roughly ten call sites across:
  - `src/services/PaylinkService.ts:303,395`
  - `src/services/ServiceBase.ts:556,560,601`
  - `src/services/TokenBridgeService.ts:186`
  - `src/services/TokenService.ts:291`
  - `src/utils/helper.ts:107`

  Fix is in one place: update `ObsidionWallet.simulateTx` to also return the new fields (forward `appCallOffset` from the underlying PXE result; implement `getPrivateReturnValuesOfAppCall` by slicing the private return values at `appCallOffset`).

- **`MessageContext.fromTxEffectAndRecipient` removed** — `src/services/PaylinkService.ts:560` needs a replacement. Likely renamed; check `@aztec/stdlib`'s `MessageContext` exports in the current version.

- **`GasSettings.default` removed** — `src/services/PaylinkService.ts:585`, `src/utils/simulatePublic.ts:61`. Check `@aztec/stdlib`'s `GasSettings` for the replacement constructor (probably `GasSettings.empty()` or similar).

- **`AztecAddress | "NO_FROM"` string-union mismatch** — `src/obsidion/ObsidionWalletTest.ts:238`. A call site passes the sentinel string `"NO_FROM"` where the callee now strictly requires `AztecAddress`. Either the sentinel needs to be replaced with `AztecAddress.zero()` + a boolean flag, or the callee's signature expanded to accept the union.

None of these block contract compilation; they block `pnpm build` from `packages/backend/` onwards.

## How to resume

```shell
# From the repo root

# 1. Verify current state
./scripts/build_contracts.sh -e account_modules email_registry paylink_email account
# Should end with: "All contracts built successfully!"

# 2a. (If tackling the email_registry chain) — start with the cheapest step
# Edit libs/jwt/Nargo.toml: base64 line → path = "../noir_base64_vendor"
./scripts/build_contracts.sh -c email_registry
# Iterate on remaining errors

# 2b. (If tackling the backend TS drift)
cd packages/backend && pnpm build
# Start with src/obsidion/ObsidionWallet.ts — fix simulateTx return type first,
# the PaylinkService/ServiceBase/TokenService errors should follow as knock-on cleanups
```

## Reference: useful upstream sources

Pulled from `/Users/jack-sw/codes/aztec/aztec-packages` (checked out at `v4.3.0-nightly.20260421`):

- `noir-projects/aztec-nr/uint-note/src/uint_note.nr` — new `UintNote::partial` / `PartialUintNote::complete` / `complete_from_private` signatures.
- `noir-projects/aztec-nr/aztec/src/oracle/capsules.nr:17` — `capsules::load(addr, slot, scope)` signature.
- `noir-projects/aztec-nr/aztec/src/macros/functions/initialization_utils.nr` — `mark_as_initialized_*` public API.
- `noir-projects/aztec-nr/aztec/src/macros/functions/mod.nr` — the `external` / `internal` / `view` / `only_self` / `authorize_once` attribute macros.
- `noir-projects/aztec-nr/aztec/src/macros/internals_functions_generation/external/public.nr:134` — `unconstrained fn $fn_name($params) -> pub $return_type` confirms `pub` on entry-point return types is auto-added by the macro (only needed manually on `#[view]` functions where the macro expansion path differs).
- `noir-projects/noir-protocol-circuits/crates/types/src/point.nr` — the `Point` / `EmbeddedCurvePoint` relationship and the `is_infinite` field removal.
- `noir-projects/noir-contracts/contracts/app/token_contract/src/main.nr` — upstream reference contract for the v4.3.0 syntax.

Diff stat for the aztec-nr changes between the two versions: ~5,000 insertions, ~2,200 deletions across 130 files (`git diff v4.1.0-rc.4..v4.3.0-nightly.20260421 --stat -- noir-projects/aztec-nr/`). The contract-authoring surface changed little beyond what's documented above; the bulk of the diff is inside `state_vars/delayed_public_mutable.nr`, `messages/`, `context/private_context.nr`, and internal oracle plumbing that contracts don't touch directly.
