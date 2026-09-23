---
title: "Mainnet migration checklist"
---

# Mainnet migration checklist

The single source of truth for turning on mainnet. The codebase is prepped so that bring-up is
**publish a manifest, fill in values, and flip a flag** — not a code scramble. Every mainnet code
path is already compiled and gated off in shipped testnet builds; this document enumerates the
values that gate it on, who owns each, and where each is set.

The per-service `.env.mainnet.example` templates are the **executable form** of this checklist — one
present-and-blank slot per var, per process. This document is the human-readable master and
references those templates rather than re-listing every var, so the two can't drift. Real secrets
never live in either — they flow through the existing KMS / Secrets-Manager IaC.

Nothing here is a deploy. Filling a slot with a real mainnet address/key/URL is the cutover; until
then every slot stays blank and testnet/sandbox behavior is byte-for-byte unchanged.

---

## 1. Coordination with oxide

Most questions resolved 2026-07-13. Oxide's mainnet document is `prod.v4.json` (one entry per
portal). **Precondition:** its prod entry is not populated yet (factory + values); until oxide
publishes it, there is no mainnet entry to pin and every value-fetch below waits.

**Resolved — no further oxide ask:**

- **Manifest supply** → the mainnet oxide pointer is `{manifestUrl: …/prod.v4.json, portal,
  expectedGitSha}`: the published mainnet config profile carries it for the web wallet and the
  services, and mobile bakes it from `EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET`,
  `EXPO_PUBLIC_OXIDE_PORTAL_MAINNET` and `EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET`. A portal
  repoint on mainnet is a profile publish plus a mobile release.
- **Version + gitSha** → **v5** (decided 2026-08-19; the earlier v4-same-sha answer is retired —
  the launch ships the v5 stack only). The mainnet profile pins oxide's v5 mainnet cut; its gitSha
  and manifest values are value-fills at cutover, and the vendor pin must sit on an
  interface-identical cut.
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

- **Mainnet manifest pointer** — `https://d9eqr2iob6msp.cloudfront.net/prod.v4.json` plus the
  prod deployment's `portal` (`OXIDE_PORTAL` for the deploy, `oxide.portal` in the profile,
  `EXPO_PUBLIC_OXIDE_PORTAL_MAINNET` in the mobile templates), filled only once oxide has
  published the populated prod entry. The wallet refuses any other document shape at boot.
- **`prod.v4.json` entry coverage** — once published, the pinned entry must carry a **numeric `rollupVersion`**,
  `registry`, `pool`, `resolverGatewayUrl`, `l2SipaBroadcaster`, and
  `token`/`portal`/`l2Token`. `entryPoint`/`ensDomain` are zero/empty **by design**: the app
  hardcodes `entryPoint` (the canonical ERC-4337 singleton) + `ensDomain` (`zk.money`), and
  `accountFactory` is a zero placeholder until oxide's ERC-4337 stack lands on mainnet — the
  prod-schema gate does NOT require those three, while every factory consumer demands the field
  non-zero and fails loudly meanwhile. The gate DOES require
  every other field present and **non-zero**, so a broken/partial manifest fails closed at boot
  rather than mid-flow. `resolverProofVerifier` is parsed but has no live consumer. The deposit fee
  is NOT a manifest field: it is an immutable on the intent implementation the `sipaFactory` serves,
  and the live `prod.json` publishes no `sipaFactory` — a mainnet manifest without one has no
  priceable SIPA rail, which the deposit reads report where they run rather than at the gate.
- **OxideAccountFactory** — ONE gate: **oxide ships the manifest `accountFactory`** (their ERC-4337
  stack on mainnet, PRs #526/#550/#551). Oxide owns the factory on every network; the deploy and
  the wallets read it off the manifest tuple, and every consumer refuses the placeholder until it
  turns real (sponsorship + bundling are Pimlico-hosted — no OxidePaymaster on mainnet). Unblock
  day, three named items:
  1. **Verify the hardcoded `MAINNET_ENTRY_POINT` / `MAINNET_ENS_DOMAIN` overlay constants against
     oxide's shipped stack** — the factory implies which EntryPoint their ERC-4337 stack targets,
     and a torn factory/entryPoint pair fails signups with no loud gate.
  2. **If any ClaimFPC is already configured against an obsidion-provisioned factory**, a
     coordinated ClaimFPC redeploy (new salt from oxide + FPCFunderDAI redeploy) must precede the
     manifest value going live — ClaimFPC binds the factory immutably at `configure`.
  3. **Standing watch-item:** an oxide factory roll between obsidion deploys silently breaks
     sponsored onboarding until the next deploy run fails loudly on the divergence.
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
  `EXPO_PUBLIC_OXIDE_PORTAL_MAINNET` (the pinned deployment's portal), `EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET`
- mainnet backend URLs (`EXPO_PUBLIC_*_URL`, incl. `EXPO_PUBLIC_ACCOUNT_SERVICE_URL`)
- `EXPO_PUBLIC_ROLLUP_ID` — checklist/warning-level (consumers catch/fallback), not a boot blocker

Each **hard-required** build-baked pointer (`NODE_URL`, `L1_RPC_URL`, `ACCOUNT_SERVICE_URL`, the
oxide profile pointers) is covered by the Release non-empty assertion at config load — a forgotten
var fails the build, it does not ship misconfigured.

**Production-safety gates that MUST be off in a real mainnet build:**

- `EXPO_PUBLIC_USE_SPONSOR_FPC` unset / `false` — it bypasses the App-Attest / ZK-sponsor fee path.
  It is auto-`true` on the simulator, so a **device** build is required to exercise the real fee
  path. Neither path is currently exercisable: both resolve through the ObsidionFPC address, which
  a mainnet profile cut from this tree omits. Mobile fee validation is blocked pending the
  replacement FPC.
- `EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=false`
- The deferred **binary-baked security flags** (RNG, `FORCE_TEST_EXPIRY`, `TX_CONFIRMATIONS`) must
  land in **this same binary** before mainnet submission — they cannot be flipped post-build.

Class-id / artifact parity and token decimals need **no** per-build check: parity holds by the v4
same-sha cut (enforced fatally by the manifest gitSha gate), and decimals are flat-18 everywhere.

> Residual precision note (not a mainnet blocker): `useSIPADepositFlow.ts:493` and
> `useReceiveFromEth.ts:510` still compute fee floors with `Number(amount) * 10 ** TOKEN_DECIMALS`
> and should use `parseEscrowAmount(amount, TOKEN_DECIMALS).atomic`. A separate fix.

### 2b. Backend runtime env — set + restart, no rebuild

Per-service template: `packages/backend/account-service/.env.mainnet.example`.

- Common: `NETWORK=mainnet`, `NODE_URL_MAINNET`, `L1_RPC_URL_MAINNET`, `L1_CHAIN_ID=1`
- account-service: the profile triple (`CONFIG_PROFILE_URL`, `CONFIG_EXPECTED_PROFILE_ID=prod-v5`,
  `NETWORK=mainnet` — chain id and registry come from the document + oxide manifest; the service
  consumes no factory),
  `OXIDE_ACCOUNT_L1_RPC_URL` (the keyed-endpoint override), the domainOwner KMS ARN,
  and `OXIDE_ACCOUNT_PIMLICO_API_KEY` / `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`
- oidc-jwk-cron: `AZTEC_NODE_URL_MAINNET` — mainnet fails closed rather than falling back to
  localhost
- **Withdrawal-finalization relayer is oxide-hosted** (not wallet-operated). There is no in-tree
  mainnet relayer; the only wallet-side item is the cutover check below. See
  `packages/tooling/sandbox-env/oxide-relayer/.env.mainnet.example` (a note, not config).

### 2c. Runtime-fetched / data op — no rebuild

- oxide manifest content (enclave, portal, l2Token, token, `oxideToken`) — resolved live from
  the published manifest; never copied into the ledger.

### 2d. Cutover blockers — must have owners

These mainnet L2 contract slots come only from the mainnet L2 deployment, all empty today:

| Slot              | Owner                                         |
| ----------------- | --------------------------------------------- |
| `sponsorFPC`      | mainnet L2 contract deployment (oxide/deploy) |
| `oidcKeyRegistry` | mainnet L2 contract deployment (oxide/deploy) |
| `passwordFPC`     | mainnet L2 contract deployment (oxide/deploy) |
| `adminAccount`    | mainnet L2 contract deployment (oxide/deploy) |

`initFPC()` skips `sponsorFPC` with a warning when it is absent, so its absence does not block
boot. (The manifest `accountFactory` is a separate onboarding blocker — oxide must ship it in
their mainnet manifest, or onboarding fails closed; see the §1 gate.)

- **Oxide-hosted mainnet relayer live + funded** — owner: **oxide**. Cutover check only; no
  wallet-side arm.

---

## 3. Shadow dry run — what it proves, what it can't

A **shadow** build is a mainnet-active binary pointed at **testnet** infrastructure. It exercises
the baked mainnet code path as far as a testnet-pointed build can.

**Build it** the same way as any dev build — an `.env` with `EXPO_PUBLIC_NETWORK=mainnet` +
`EXPO_PUBLIC_ENABLE_MAINNET=true` and all pointers (node, L1 RPC, rollup id, shadow registry, oxide
manifest) aimed at **testnet**, then `expo run:ios --device`.

**Prerequisite:** a mainnet-active build reads the **mainnet** L2 contract slots, which are empty
today. Point the shadow at a
document whose **mainnet** L2 entries — `sponsorFPC`, `oidcKeyRegistry`,
`passwordFPC`, `oxideToken`, `adminAccount` — hold the **testnet** addresses (a shadow profile
served for the build via `EXPO_PUBLIC_CONFIG_PROFILE_URL`, hand-authored from the staging
document with mainnet := testnet values).

**Reliably validates:** config-boot → oxide-profile resolution → tag-resolution →
deposit-**address** generation.

**Coverage boundary — do not overclaim:**

- `TARGET_CHAIN` is compile-derived from `NETWORK`, so a mainnet build is hardwired to chain **1**
  regardless of the testnet pointers.
- **The L2 send cannot pass:** mobile has no reachable fee payer on a profile without an
  ObsidionFPC address, so a send fails at fee resolution before the chain-context question arises.
  (Independently, a mainnet build's PXE is stamped chain 1 but runs against a Sepolia-backed node,
  so account setup / send would prove against a mismatched chain context anyway.)
- It **cannot** validate the L1 legs: the deposit switch-chain request and withdrawal message-hash
  bind chain-1, which won't line up with a Sepolia `L1_RPC_URL`.
- It cannot exercise real BOLD-token L1 contract behavior, gas / finality / reorg, or the actual
  mainnet oxide profile arm (it runs a testnet-ish oxide arm). The mainnet fee/FPC path is not
  exercisable at all — see the fee-payer note above.

**Shadow-uncovered residue → validated at cutover:**

| Residue                                                        | How it's validated                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1 deposit / withdrawal legs (chain-1 bound)                   | staged-mainnet smoke on real chain-1                                                                                                                                                                                                          |
| Real BOLD-token L1 behavior, gas / finality / reorg            | staged-mainnet smoke                                                                                                                                                                                                                          |
| Mainnet fee / FPC path                                         | **Blocked** — mobile has no fee payer until the replacement FPC lands                                                                                                                                                                         |
| Real L2 send (mobile)                                          | **Blocked** — same fee-payer dependency                                                                                                                                                                                                       |
| Token address == expected BOLD + live decimals                 | on-chain `decimals()` read (`verify-live-decimals`)                                                                                                                                                                                           |
| Boot read vs oxide-tuple-apply ordering on empty registry rows | staged-mainnet smoke: with the manifest live but registry rows not yet synced, confirm the boot L1-address read resolves _after_ the tuple overlay applies rather than throwing-then-wedging — populate the rows (sync) before enabling flows |

---

## 4. Rollout sequencing

- The mobile mainnet binary must clear **App Store review before** oxide cutover — sequence the
  shadow build early enough to leave review lead time.
- The deferred binary-baked security items (§2a) must be in that **same** reviewed binary.
- "Values-and-a-flag" is bounded by the §3 coverage boundary: the L1 legs are only proven at the
  staged-mainnet smoke, not by the shadow. The mobile fee path is not proven anywhere until the
  replacement FPC lands.
