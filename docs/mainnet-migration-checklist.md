---
title: "Mainnet migration checklist"
---

# Mainnet migration checklist

This checklist defines the requirements for enabling mainnet. Enablement requires publishing a
manifest, setting the required values, and enabling the mainnet flag. Every mainnet code path is
already compiled and disabled in shipped testnet builds. This document lists the values that enable
each path, the owner of each value, and where to set it. See
[DESIGN.md → Mainnet migration](../DESIGN.md#57-mainnet-migration) for the network/config model
behind it.

The per-service `.env.mainnet.example` templates contain one blank entry per variable and process.
This document references those templates instead
of listing every variable again, which avoids duplicate definitions. Neither location contains real
secrets. The existing KMS and Secrets Manager infrastructure supplies them.

This checklist does not deploy anything. Setting a real mainnet address, key, or URL performs the cutover; until
then every slot stays blank and testnet/sandbox behavior is byte-for-byte unchanged.

---

## 1. Coordination with oxide

Most questions were resolved on 2026-07-13. Oxide's `prod.json` is published, so the remaining work
is to retrieve its values and complete the operator deployments.

**Resolved — no further information required from Oxide:**

- **Manifest supply** → Design B: the mainnet oxide profile is **env-supplied**
  (`EXPO_PUBLIC_OXIDE_*_MAINNET`), not a bundled default. The binary contains no default mainnet manifest URL.
- **Version + gitSha** → **v4, same gitSha** as the pinned release. No new release means no vendor
  update, pin update, class-id regeneration, or allowlist expansion. The `v4` version string is already allowlisted.
- **Manifest mismatch tolerance** → matching SHA values prevent a version mismatch; mainnet keeps `manifest-incompatible`
  **fatal** (a wrong manifest fails closed rather than degrading to empty registry rows with real
  funds).
- **L1 token + decimals** → **BOLD** `0x6440f144b7e50d6a8439336510312d2f54beb01d`, **18 dp**
  (owner-asserted; not defined in this repository). Every network currently uses 18 decimal places.
  The manifest supplies the token address, and `tokenDecimalsForNetwork` supplies the base. **Address
  definition:** the `token` field in the published mainnet manifest. **Cutover verification:** read
  the live mainnet token `decimals()` and assert the manifest `token` equals the expected BOLD
  address before enabling flows — extend `packages/sdk/scripts/verify-live-decimals.ts`.
- **P256 / EIP-7951 precompile** → **confirmed live on mainnet**; the account-service
  gasless-onboarding requirement is satisfied.
- **zkPassport cert-root posture** → **N/A** (not used on mainnet).
- **Chain-confirmation / reorg** → deferred (the `TX_CONFIRMATIONS` security item), not actioned
  here.

**Still open — operator deploys + value fills:**

- **Mainnet manifest URL** — published at `https://d9eqr2iob6msp.cloudfront.net/prod.json` and
  filled into the `.env.mainnet.example` templates (Design B, env-supplied).
- **`prod.json` field coverage** — the live manifest includes a **numeric `rollupVersion`**,
  `registry`, `pool`, `depositFeeStore`, `resolverGatewayUrl`, `l2SipaBroadcaster`, and
  `token`/`portal`/`l2Token`. `accountFactory`/`entryPoint`/`ensDomain` are zero/empty **by
  design**: the app defines `entryPoint` (the canonical ERC-4337 singleton) and `ensDomain` in code
  (`zk.money`) and reads the self-deployed factory from the registry, so the mainnet prod-schema
  validation does not require those three. It requires every other field to be present and **non-zero**, so
  an incomplete manifest fails closed at startup rather than during an operation. The parser reads
  `resolverProofVerifier`, but no component uses it.
- **OxideAccountFactory** — deployed by the operator runbook (#629), not supplied by Oxide. Its address
  is published into the registry `l1Addresses.mainnet.factory`; onboarding reads it from there and
  every deployment operation's `initCode` targets it (sponsorship + bundling are Pimlico-hosted — no
  OxidePaymaster on mainnet).
- **Mainnet resolver preferred owner (optional)** — the first mainnet build includes **none** and
  fails closed on more than one resolver candidate (anti-squatter). If oxide designates a canonical
  mainnet resolver owner, provide it and add it to the mainnet resolver-selection policy.

**Requirement:** every value question above has a recorded answer or a named owner before the cutover
change is attempted.

---

## 2. Configuration values

There are four kinds of value, based on how they are changed. Each service template contains the
required blank entries.

### 2a. Compiled into mobile — requires a build and App Store review

Bundle-time `EXPO_PUBLIC_*` reads (see `packages/mobile/wallet-mobile/.env.mainnet.example`). These
are compiled into the binary; changing one means a new build.

- `EXPO_PUBLIC_NETWORK=mainnet`, `EXPO_PUBLIC_ENABLE_MAINNET=true`
- `EXPO_PUBLIC_NODE_URL_MAINNET`, `EXPO_PUBLIC_L1_RPC_URL_MAINNET`
- oxide profile (Design B): `EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET`,
  `EXPO_PUBLIC_OXIDE_VERSION_MAINNET` (`v4`), `EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET`
- mainnet backend URLs (`EXPO_PUBLIC_*_URL`, incl. `EXPO_PUBLIC_ACCOUNT_SERVICE_URL`)
- `EXPO_PUBLIC_ROLLUP_ID` — checklist/warning-level (consumers catch/fallback), not a boot blocker

Each required compiled pointer (`NODE_URL`, `L1_RPC_URL`, `ACCOUNT_SERVICE_URL`, and the Oxide
profile pointers) has a non-empty assertion when Release configuration loads. A missing variable
fails the build instead of producing a misconfigured release.

**Production safety settings that must be disabled in a mainnet build:**

- `EXPO_PUBLIC_USE_SPONSOR_FPC` unset / `false` — it bypasses the App-Attest / ZK-sponsor fee path.
  It is auto-`true` on the simulator, so a **device** build is required to exercise the real fee
  path.
- `EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=false`
- The deferred security flags compiled into the binary (RNG, `FORCE_TEST_EXPIRY`, and
  `TX_CONFIRMATIONS`) must be included in **this same binary** before mainnet submission. They cannot
  be changed after the build.

Class-id and artifact parity and token decimals need **no** per-build check. The v4 release uses the
same SHA, enforced by the manifest `gitSha` check, and every network uses 18 decimal places.

> Residual precision note (not a mainnet blocker): `useSIPADepositFlow.ts:493` and
> `useReceiveFromEth.ts:510` still compute fee floors with `Number(amount) * 10 ** TOKEN_DECIMALS`
> and should use `parseEscrowAmount(amount, TOKEN_DECIMALS).atomic`. A separate fix.

### 2b. Backend runtime env — set + restart, no rebuild

Per-service templates: `packages/backend/{address-registry,account-service}/`
`.env.mainnet.example`.

- Common: `NETWORK=mainnet`, `NODE_URL_MAINNET`, `L1_RPC_URL_MAINNET`, `L1_CHAIN_ID=1`
- account-service: `OXIDE_ACCOUNT_{CHAIN_ID,L1_RPC_URL,FACTORY,REGISTRY}`, the domainOwner KMS ARN,
  and `OXIDE_ACCOUNT_PIMLICO_API_KEY` / `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`
- oidc-jwk-cron: `AZTEC_NODE_URL_MAINNET` — mainnet fails closed rather than falling back to
  localhost
- **Withdrawal-finalization relayer is oxide-hosted** (not wallet-operated). There is no in-tree
  mainnet relayer; the only wallet-side item is the cutover check below. See
  `packages/backend/oxide-relayer/.env.mainnet.example` (a note, not config).

### 2c. Runtime-fetched / data op — no rebuild

- oxide manifest content (enclave, portal, l2Token, token) — resolved live from the published
  manifest.
- the `token` / `portal` + `assertedToken` mainnet registry rows, patched by `sync-from-oxide`:
  `SYNC_TARGET_NETWORK=mainnet OXIDE_EXPECTED_GIT_SHA=<sha> pnpm sync`. The gitSha input is
  **mandatory** on mainnet — the sync runs a strict prod-schema + fatal same-sha preflight before
  any write.

### 2d. Cutover blockers not covered by sync; owners required

`sync-from-oxide` writes only `assertedToken.address[mainnet]` and
`l1Addresses[mainnet].{token, portal}`. It does **not** write these mainnet L2 contract slots, all
empty today:

| Slot              | Owner                                         |
| ----------------- | --------------------------------------------- |
| `sponsorFPC`      | mainnet L2 contract deployment (oxide/deploy) |
| `obsidionFPC`     | mainnet L2 contract deployment (oxide/deploy) |
| `oidcKeyRegistry` | mainnet L2 contract deployment (oxide/deploy) |
| `passwordFPC`     | mainnet L2 contract deployment (oxide/deploy) |
| `adminAccount`    | mainnet L2 contract deployment (oxide/deploy) |

Without `sponsorFPC` the mobile boot's `initFPC()` throws — "manifest publish + sync" alone is
insufficient. (`l1Addresses.mainnet.factory` is a separate onboarding blocker — the self-deployed
OxideAccountFactory must be published there, or onboarding fails closed.)

- **Oxide-hosted mainnet relayer live + funded** — owner: **oxide**. Verify it during cutover; no
  wallet-side setting enables it.

---

## 3. Shadow dry run coverage

A **shadow** build is a mainnet-active binary pointed at **testnet** infrastructure. It exercises
the compiled mainnet code path as far as a testnet configuration allows.

**Build it** the same way as any dev build — an `.env` with `EXPO_PUBLIC_NETWORK=mainnet` +
`EXPO_PUBLIC_ENABLE_MAINNET=true` and all pointers (node, L1 RPC, rollup id, shadow registry, oxide
manifest) aimed at **testnet**, then `expo run:ios --device`.

**Startup prerequisite:** a mainnet-active build reads the **mainnet** L2 contract entries,
which are empty today, and `initFPC()` throws if `sponsorFPC` is missing. Point the shadow at a
registry whose **mainnet** L2 slots — `sponsorFPC`, `obsidionFPC`, `oidcKeyRegistry`, `passwordFPC`,
`assertedToken`, `adminAccount` — hold the **testnet** addresses (a served shadow registry via
`EXPO_PUBLIC_ADDRESS_REGISTRY_URL`, or a local `deployed-contracts.json` copy with mainnet :=
testnet values).

**Reliably validates:** config-boot → oxide-profile resolution → tag-resolution →
deposit-**address** generation.

**Coverage limits:**

- `TARGET_CHAIN` is compile-derived from `NETWORK`, so a mainnet build is compiled for chain **1**
  regardless of the testnet pointers.
- **The L2 send is best-effort only:** a mainnet build's PXE is configured for chain 1 but runs against a
  Sepolia-backed node, so account setup / send may fail or prove against a mismatched chain context.
  A successful L2 send may provide additional evidence, but it is not a required validation result.
- It **cannot** validate the L1 legs: the deposit switch-chain request and withdrawal message-hash
  bind chain 1, which does not match a Sepolia `L1_RPC_URL`.
- It cannot exercise real BOLD-token L1 contract behavior, gas / finality / reorg, the mainnet
  fee/FPC path (the simulator forces `USE_SPONSOR_FPC`), or the actual mainnet Oxide profile (it
  runs the testnet profile).

**Not covered by the shadow build:**

| Gap                                                            | Validation                                                                                                                                                                                                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1 deposit / withdrawal legs (chain-1 bound)                   | staged-mainnet smoke on real chain-1                                                                                                                                                                                                          |
| Real BOLD-token L1 behavior, gas / finality / reorg            | staged-mainnet smoke                                                                                                                                                                                                                          |
| Mainnet fee / FPC path                                         | device build with the real `USE_SPONSOR_FPC` path                                                                                                                                                                                             |
| Real L2 send                                                   | staged-mainnet smoke                                                                                                                                                                                                                          |
| Token address == expected BOLD + live decimals                 | on-chain `decimals()` read (`verify-live-decimals`)                                                                                                                                                                                           |
| Boot read vs oxide-tuple-apply ordering on empty registry rows | staged-mainnet smoke: with the manifest available but registry rows not yet synchronized, confirm that the boot L1-address read occurs _after_ the tuple overlay. Synchronize the rows before enabling flows so startup does not fail. |

---

## 4. Rollout sequencing

- The mobile mainnet binary must clear **App Store review before** oxide cutover — sequence the
  shadow build early enough to leave review lead time.
- The deferred security items compiled into the binary (§2a) must be in that **same** reviewed binary.
- Configuration-only enablement is subject to the §3 coverage limits: the L1 operations and real fee path are only
  proven at the staged-mainnet smoke, not by the shadow.
