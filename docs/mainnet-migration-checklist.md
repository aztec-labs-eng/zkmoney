---
title: "Mainnet migration checklist"
---

# Mainnet migration checklist

The single source of truth for turning on mainnet. The codebase is prepped so that bring-up is
**publish a manifest, fill in values, and flip a flag** — not a code scramble. Every mainnet code
path is already compiled and gated off in shipped testnet builds; this document enumerates the
values that gate it on, who owns each, and where each is set. See
[DESIGN.md → Mainnet migration](../DESIGN.md#57-mainnet-migration) for the network/config model
behind it.

The per-service `.env.mainnet.example` templates are the **executable form** of this checklist — one
present-and-blank slot per var, per process. This document is the human-readable master and
references those templates rather than re-listing every var, so the two can't drift. Real secrets
never live in either — they flow through the existing KMS / Secrets-Manager IaC.

Nothing here is a deploy. Filling a slot with a real mainnet address/key/URL is the cutover; until
then every slot stays blank and testnet/sandbox behavior is byte-for-byte unchanged.

---

## 1. Coordination with oxide

Most questions resolved 2026-07-13; oxide's `prod.json` is published, so only value-fetches from it
and the operator-side deploys remain.

**Resolved — no further oxide ask:**

- **Manifest supply** → Design B: the mainnet oxide profile is **env-supplied**
  (`EXPO_PUBLIC_OXIDE_*_MAINNET`), not a bundled default. There is no baked mainnet manifest URL.
- **Version + gitSha** → **v5** (decided 2026-08-19; the earlier v4-same-sha answer is retired —
  the launch ships the v5 stack only). The mainnet profile pins oxide's v5 mainnet cut; its gitSha
  and manifest values are value-fills at cutover, and the vendor pin must sit on an
  interface-identical cut (DESIGN.md §5.5).
- **Manifest-drift tolerance** → same-sha means no drift; mainnet keeps `manifest-incompatible`
  **fatal** (a wrong manifest fails closed rather than degrading to empty registry rows with real
  funds).
- **L1 token + decimals** → **BOLD** `0x6440f144b7e50d6a8439336510312d2f54beb01d`, **18 dp**
  (owner-asserted; not an in-repo source today). Already wired flat-18 on every network — the
  manifest supplies the token address, `tokenDecimalsForNetwork` supplies the base. **Source of
  truth for the address:** the published mainnet manifest `token`. **Cutover verification:** read
  the live mainnet token `decimals()` and assert the manifest `token` equals the expected BOLD
  address before enabling flows — extend `packages/sdk/scripts/verify-live-decimals.ts`.
- **P256 / EIP-7951 precompile** → **confirmed live on mainnet**; the account-service
  gasless-onboarding gate is satisfied.
- **zkPassport cert-root posture** → **N/A** (not used on mainnet).
- **Chain-confirmation / reorg** → deferred (the `TX_CONFIRMATIONS` security item), not actioned
  here.

**Still open — operator deploys + value fills:**

- **Mainnet manifest URL** — published at `https://d9eqr2iob6msp.cloudfront.net/prod.json` and
  filled into the `.env.mainnet.example` templates (Design B, env-supplied).
- **`prod.json` field coverage** — the live manifest carries a **numeric `rollupVersion`**,
  `registry`, `pool`, `depositFeeStore`, `resolverGatewayUrl`, `l2SipaBroadcaster`, and
  `token`/`portal`/`l2Token`. `accountFactory`/`entryPoint`/`ensDomain` are zero/empty **by
  design**: the app hardcodes `entryPoint` (the canonical ERC-4337 singleton) + `ensDomain`
  (`zk.money`) and reads the self-deployed factory from the registry, so the mainnet prod-schema
  gate does NOT require those three. It DOES require every other field present and **non-zero**, so
  a broken/partial manifest fails closed at boot rather than mid-flow. `resolverProofVerifier` is
  parsed but has no live consumer.
- **OxideAccountFactory** — ours, NOT oxide-supplied. The mainnet contracts deploy resolves it from
  the registry `l1Addresses.mainnet.factory` (or, explicitly armed, CREATE-deploys one as a
  provision-only run — `docs/deploy-runbook.md`); onboarding reads the same slot and every
  deploying op's `initCode` targets it (sponsorship + bundling are Pimlico-hosted — no
  OxidePaymaster on mainnet). The prod SSM copy (`account-service/OXIDE_ACCOUNT_FACTORY`) is
  operator-seeded from that slot, never oxide-synced, and the deploy's `EXPECT_MAINNET_FACTORY`
  gate asserts the two agree before ClaimFPC binds the factory.
- **Mainnet resolver preferred owner (optional)** — the first mainnet build ships with **none** and
  fails closed on more than one resolver candidate (anti-squatter). If oxide designates a canonical
  mainnet resolver owner, provide it and thread it through the mainnet resolver-selection policy.

**Gate:** every value question above has a recorded answer or a named owner before the cutover
change is attempted.

---

## 2. Value slots — where each is set

Four kinds of slot, by how you change them. Each service's blank template is the fill-in form.

### 2a. Build-baked (mobile) — needs a build + App Store review

Bundle-time `EXPO_PUBLIC_*` reads (see `packages/mobile/wallet-mobile/.env.mainnet.example`). These
are compiled into the binary; changing one means a new build.

- `EXPO_PUBLIC_NETWORK=mainnet`, `EXPO_PUBLIC_ENABLE_MAINNET=true`
- `EXPO_PUBLIC_NODE_URL_MAINNET`, `EXPO_PUBLIC_L1_RPC_URL_MAINNET`
- oxide profile (Design B): `EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET`,
  `EXPO_PUBLIC_OXIDE_VERSION_MAINNET` (`v4`), `EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET`
- mainnet backend URLs (`EXPO_PUBLIC_*_URL`, incl. `EXPO_PUBLIC_ACCOUNT_SERVICE_URL`)
- `EXPO_PUBLIC_ROLLUP_ID` — checklist/warning-level (consumers catch/fallback), not a boot blocker

Each **hard-required** build-baked pointer (`NODE_URL`, `L1_RPC_URL`, `ACCOUNT_SERVICE_URL`, the
oxide profile pointers) is covered by the Release non-empty assertion at config load — a forgotten
var fails the build, it does not ship misconfigured.

**Production-safety gates that MUST be off in a real mainnet build:**

- `EXPO_PUBLIC_USE_SPONSOR_FPC` unset / `false` — it bypasses the App-Attest / ZK-sponsor fee path.
  It is auto-`true` on the simulator, so a **device** build is required to exercise the real fee
  path.
- `EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=false`
- The deferred **binary-baked security flags** (RNG, `FORCE_TEST_EXPIRY`, `TX_CONFIRMATIONS`) must
  land in **this same binary** before mainnet submission — they cannot be flipped post-build.

Class-id / artifact parity and token decimals need **no** per-build check: parity holds by the v4
same-sha cut (enforced fatally by the manifest gitSha gate), and decimals are flat-18 everywhere.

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

### 2d. Cutover blockers NOT covered by sync — must have owners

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

- **Oxide-hosted mainnet relayer live + funded** — owner: **oxide**. Cutover check only; no
  wallet-side arm.

---

## 3. Shadow dry run — what it proves, what it can't

A **shadow** build is a mainnet-active binary pointed at **testnet** infrastructure. It exercises
the baked mainnet code path as far as a testnet-pointed build can.

**Build it** the same way as any dev build — an `.env` with `EXPO_PUBLIC_NETWORK=mainnet` +
`EXPO_PUBLIC_ENABLE_MAINNET=true` and all pointers (node, L1 RPC, rollup id, shadow registry, oxide
manifest) aimed at **testnet**, then `expo run:ios --device`.

**Prerequisite (or it can't boot):** a mainnet-active build reads the **mainnet** L2 contract slots,
which are empty today, and `initFPC()` throws if `sponsorFPC` is missing. Point the shadow at a
registry whose **mainnet** L2 slots — `sponsorFPC`, `obsidionFPC`, `oidcKeyRegistry`, `passwordFPC`,
`assertedToken`, `adminAccount` — hold the **testnet** addresses (a served shadow registry via
`EXPO_PUBLIC_ADDRESS_REGISTRY_URL`, or a local `deployed-contracts.json` copy with mainnet :=
testnet values).

**Reliably validates:** config-boot → oxide-profile resolution → tag-resolution →
deposit-**address** generation.

**Coverage boundary — do not overclaim:**

- `TARGET_CHAIN` is compile-derived from `NETWORK`, so a mainnet build is hardwired to chain **1**
  regardless of the testnet pointers.
- **The L2 send is best-effort only:** a mainnet build's PXE is stamped chain 1 but runs against a
  Sepolia-backed node, so account setup / send may fail or prove against a mismatched chain context.
  Treat a green L2 send as a bonus, not a gate.
- It **cannot** validate the L1 legs: the deposit switch-chain request and withdrawal message-hash
  bind chain-1, which won't line up with a Sepolia `L1_RPC_URL`.
- It cannot exercise real BOLD-token L1 contract behavior, gas / finality / reorg, the mainnet
  fee/FPC path (the simulator forces `USE_SPONSOR_FPC`), or the actual mainnet oxide profile arm (it
  runs a testnet-ish oxide arm).

**Shadow-uncovered residue → validated at cutover:**

| Residue                                                        | How it's validated                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1 deposit / withdrawal legs (chain-1 bound)                   | staged-mainnet smoke on real chain-1                                                                                                                                                                                                          |
| Real BOLD-token L1 behavior, gas / finality / reorg            | staged-mainnet smoke                                                                                                                                                                                                                          |
| Mainnet fee / FPC path                                         | device build with the real `USE_SPONSOR_FPC` path                                                                                                                                                                                             |
| Real L2 send                                                   | staged-mainnet smoke                                                                                                                                                                                                                          |
| Token address == expected BOLD + live decimals                 | on-chain `decimals()` read (`verify-live-decimals`)                                                                                                                                                                                           |
| Boot read vs oxide-tuple-apply ordering on empty registry rows | staged-mainnet smoke: with the manifest live but registry rows not yet synced, confirm the boot L1-address read resolves _after_ the tuple overlay applies rather than throwing-then-wedging — populate the rows (sync) before enabling flows |

---

## 4. Rollout sequencing

- The mobile mainnet binary must clear **App Store review before** oxide cutover — sequence the
  shadow build early enough to leave review lead time.
- The deferred binary-baked security items (§2a) must be in that **same** reviewed binary.
- "Values-and-a-flag" is bounded by the §3 coverage boundary: the L1 legs and real fee path are only
  proven at the staged-mainnet smoke, not by the shadow.
