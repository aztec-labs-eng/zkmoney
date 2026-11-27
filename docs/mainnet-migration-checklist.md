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
  services. A portal repoint on mainnet is a profile publish.
- **Version + gitSha** → **v5** (decided 2026-08-19; the earlier v4-same-sha answer is retired —
  the launch ships the v5 stack only). The mainnet profile pins oxide's v5 mainnet cut; its gitSha
  and manifest values are value-fills at cutover, and the vendor pin must sit on an
  interface-identical cut.
- **Manifest-drift tolerance** → `expectedGitSha` records deployment provenance; SHA drift does not block manifest reads on mainnet, and the registry client warns when it applies a different non-empty SHA. Mainnet keeps structural `manifest-incompatible` errors **fatal** so a broken manifest cannot degrade to empty registry rows with real funds.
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
  prod deployment's `portal` (`OXIDE_PORTAL` for the deploy, `oxide.portal` in the profile), filled only once oxide has
  published the populated prod entry. The wallet refuses any other document shape at boot.
- **`prod.v4.json` entry coverage** — once published, the pinned entry must carry a **numeric `rollupVersion`**, an http(s) `resolverGatewayUrl`, a **non-zero** `resolverOperator` when it names a `forwardingTable`, and **non-zero** `registry`, `plainWithdrawalExecutor`, `l2Broadcaster`, and `token`/`portal`/`l2Token` (`assertProdOxideTuple`), so a broken/partial manifest fails closed at boot rather than mid-flow. `swapEscrowFactory` is optional, but a published one must be non-zero. `entryPoint`/`ensDomain` are zero/empty **by design**: the app hardcodes `entryPoint` (the canonical ERC-4337 singleton) + `ensDomain` (`zk.money`), and `accountFactory` is a zero placeholder until oxide's ERC-4337 stack lands on mainnet — the gate does not check them, while every factory consumer demands the field non-zero and fails loudly meanwhile. Other entries on the pinned rollup count as migration sources only when they carry a `plainWithdrawalExecutor`. `resolverProofVerifier` is parsed but has no live consumer. The deposit fee is NOT a manifest field: it is an immutable on the intent implementation the `sipaFactory` serves, and the live `prod.json` publishes no `sipaFactory` — a mainnet manifest without one has no priceable SIPA rail, which the deposit reads report where they run rather than at the gate.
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

**Gate:** every value question above has a recorded answer or a named owner before the cutover
change is attempted.

---

## 2. Value slots — where each is set

Three kinds of slot, by how you change them. Each service's blank template is the fill-in form.

### 2a. Backend runtime env — set + restart, no rebuild

Per-service template: `packages/backend/account-service/.env.mainnet.example`.

- Common: `NETWORK=mainnet`, `NODE_URL_MAINNET`, `L1_RPC_URL_MAINNET`, `L1_CHAIN_ID=1`
- account-service: the profile triple (`CONFIG_PROFILE_URL`, `CONFIG_EXPECTED_PROFILE_ID=prod-v5`,
  `NETWORK=mainnet` — chain id and registry come from the document + oxide manifest; the service
  consumes no factory),
  `OXIDE_ACCOUNT_L1_RPC_URL` (the keyed-endpoint override), the domainOwner KMS ARN,
  and `OXIDE_ACCOUNT_PIMLICO_API_KEY` / `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`
- oidc-jwk-cron: `AZTEC_NODE_URL_MAINNET` — mainnet fails closed rather than falling back to
  localhost
- **The wallet's Oxide periphery owns, runs and funds the relayers, mainnet included**
  (`iac/modules/oxide-periphery/relayer`, released by
  `.github/workflows/oxide-periphery-relayer.yml`). It runs them for dev, devnext and staging
  today; prod has none yet (`iac/oxide-periphery/services.tf`), so standing it up is the cutover
  item below. The in-tree `packages/tooling/sandbox-env/oxide-relayer` runner is sandbox-only.

### 2b. Runtime-fetched / data op — no rebuild

- oxide manifest content (enclave, portal, l2Token, token, `oxideToken`) — resolved live from
  the published manifest; never copied into the ledger.

### 2c. Cutover blockers — must have owners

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

- **Mainnet relayer stood up + funded in the Oxide periphery** — owner: **wallet**. Add prod as a
  relayer target (`iac/oxide-periphery/services.tf` and
  `.github/workflows/oxide-periphery-relayer.yml` run none for prod today), release a relayer for
  the mainnet Portal, and fund its signer.

---

## 3. Validated at cutover

These are proven only against real chain-1:

| Residue                                                        | How it's validated                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1 deposit / withdrawal legs (chain-1 bound)                   | staged-mainnet smoke on real chain-1                                                                                                                                                                                                          |
| Real BOLD-token L1 behavior, gas / finality / reorg            | staged-mainnet smoke                                                                                                                                                                                                                          |
| Token address == expected BOLD + live decimals                 | on-chain `decimals()` read (`verify-live-decimals`)                                                                                                                                                                                           |
| Boot read vs oxide-tuple-apply ordering on empty registry rows | staged-mainnet smoke: with the manifest live but registry rows not yet synced, confirm the boot L1-address read resolves _after_ the tuple overlay applies rather than throwing-then-wedging — populate the rows (sync) before enabling flows |
