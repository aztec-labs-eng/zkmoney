---
title: account-service ERC-4337 deploy runbook (env-parameterized)
---

# account-service ERC-4337 deploy runbook (env-parameterized)

`account-service` is the ERC-4337 gasless-onboarding operator: a domain `NameClaim` signer + a
funded `OxidePaymaster` sponsor + a single-EOA bundler. This runbook brings up **the
Obsidion-owned ERC-4337 stack it runs against** — `OxideAccountFactory` + `OxidePaymaster`, which
**we deploy and own** (on mainnet oxide does not deploy them; on testnet we stop borrowing
oxide's).

**One procedure, two tiers.** The steps are identical on staging (Sepolia, chain `11155111`) and
prod (mainnet, chain `1`). Everything that differs is **data + governance**, captured once in the
[env matrix](#env-matrix) — never a different sequence. Staging is the live rehearsal: running this
runbook end-to-end against staging **is** the test that proves it before mainnet. See
[what the rehearsal does not cover](#what-the-rehearsal-does-not-cover) for the honest gaps.

> **Read before touching prod.** The paymaster `owner` can drain the full EntryPoint deposit via
> `withdrawTo` (`onlyOwner`, unlimited). Ownership is therefore transferred to a **gated key BEFORE
> any funds land** ([Step 6](#step-6--transfer-paymaster-ownership-to-the-gated-key-r11)). The
> deployer never owns a funded paymaster. Fund-moving steps on prod run through the reviewer-gated
> ops workflow, not a laptop.

---

## Env matrix

Fill these from the tier's `terraform output` and the tier config; the rest of the runbook reads
them as `<PLACEHOLDER>`.

| Field | staging | prod |
| ----- | ------- | ---- |
| `<CHAIN_ID>` (`OXIDE_ACCOUNT_CHAIN_ID`) | `11155111` | `1` |
| `<REGION>` | `eu-west-2` | prod region (per `iac/envs/prod`) |
| `<PROFILE>` (AWS SSO) | staging account profile | prod account profile (separate account) |
| `<NAME_PREFIX>` | `obsidion-staging` | `obsidion-prod` |
| `<ZONE>` | `staging.zk.money` | `zk.money` |
| `<SSM_PREFIX>` | `/obsidion/staging` | `/obsidion/prod` |
| tfstate | `obsidion-tfstate` | `obsidion-tfstate-prod` |
| GitHub Environment | `staging` | `production` (required reviewers) |
| deploy trigger | branch push | **tag-only** (`v*`) |
| image-roll workflow | `deploy-backend-staging` | `deploy-backend-prod` *(Phase 2)* |
| ops workflow (deploy/fund/transfer) | laptop-SSO *(Phase 1 rehearsal)* | `account-service-ops-prod.yml` reviewer-gated *(Phase 2)* |
| seed / validate scripts | `seed-staging-secrets.sh` / `validate-staging-secrets.sh` | `seed-prod-secrets.sh` / `validate-prod-secrets.sh` *(Phase 2)* |
| `ALLOW_RAW_KEYS` | present until the cutover, then **dropped** | **never present** |
| domainOwner custody | AWS-generated KMS (BYOK optional) | KMS, **BYOK recommended** (`byok=true`, dual-control backup) |
| oxide Registry | oxide's testnet Registry (already live) | oxide's mainnet Registry — **deployed by the [handshake](#step-2--oxide-domainowner-handshake-mainnet-only) binding our domainOwner** |
| `<PER_OP_MAX_COST_WEI>` | test value | real mainnet per-op wei |

The KMS key ARNs and the owner-transfer target come straight from `terraform output`:

```sh
cd iac/envs/<TIER>
terraform output account_service_domain_owner_key_arn
terraform output account_service_paymaster_signer_key_arn
terraform output account_service_bundler_key_arn
terraform output account_service_deployer_key_arn
terraform output account_service_paymaster_owner_target   # { kms_key_arn, multisig_address }
```

---

## Auth × run-location

Every step falls into one authorization tier and one allowed run location. **KMS never exposes key
material** — a "KMS-signer" step authorizes a principal to call `kms:Sign`, it does not hand out a
key. Any residual raw-key path prompts with `read -rs`; **no private key is ever echoed, pasted
inline, or written to `.env`.**

| Action | Auth tier | Signs with | staging | prod |
| ------ | --------- | ---------- | ------- | ---- |
| `terraform apply`, seed/validate secrets, rds-bootstrap, DB tunnel | AWS-privileged | — (SSO) | laptop-SSO | laptop-SSO (admin) |
| `kms-eoa-address.mjs` (derive address) | read-only | `kms:GetPublicKey` | anywhere w/ SSO | anywhere w/ SSO |
| `deploy:erc4337` (deploy stack) | KMS-signer | deployer key | laptop-SSO | **reviewer-gated CI** (ops workflow) |
| Ownable2Step owner transfer | KMS-signer | deployer, then gated owner | laptop-SSO | **reviewer-gated CI** / multisig |
| `fund:operator` (report) | unprivileged | — (read-only) | anywhere | anywhere |
| `fund:operator --execute` deposit + float | KMS-signer | funding wallet | laptop-SSO | **reviewer-gated CI** |
| `fund:operator --execute` stake | KMS-signer | **gated owner** | laptop-SSO | **reviewer-gated CI only** |
| `verify:bootstrap` | unprivileged | — (read-only) | anywhere | anywhere |

> On prod the deploy / fund / owner-transfer broadcasts run through `account-service-ops-prod.yml`
> (`environment: production`, required reviewers) so they carry a reviewer gate. A retained
> break-glass laptop path requires a documented two-person witness.

---

## Local setup for the operator scripts

The three scripts (`deploy:erc4337`, `fund:operator`, `verify:bootstrap`) run from a checkout of
this repo and read `packages/backend/account-service/.env` via dotenv. Populate it with
**addresses, RPC, chain-id, per-op-max-cost, and KMS ARNs only** — the signing keys stay in KMS and
are reached through the active AWS SSO session, so **no private key belongs in `.env`**:

```sh
aws sso login --profile <PROFILE>
export AWS_PROFILE=<PROFILE>
export AWS_REGION=<REGION>

# packages/backend/account-service/.env
OXIDE_ACCOUNT_L1_RPC_URL=<paid RPC for the tier>
OXIDE_ACCOUNT_CHAIN_ID=<CHAIN_ID>
OXIDE_ACCOUNT_PER_OP_MAX_COST_WEI=<PER_OP_MAX_COST_WEI>
OXIDE_ACCOUNT_DEPLOYER_KMS_KEY_ARN=<account_service_deployer_key_arn>
OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN=<account_service_paymaster_signer_key_arn>
OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN=<account_service_bundler_key_arn>
OXIDE_ACCOUNT_PAYMASTER_OWNER_KMS_KEY_ARN=<owner target kms_key_arn, if not a multisig>
OXIDE_ACCOUNT_FUNDING_KMS_KEY_ARN=<funding wallet key arn>
OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN=<account_service_domain_owner_key_arn>
# addresses are added as they are produced:
#   OXIDE_ACCOUNT_REGISTRY, OXIDE_ACCOUNT_FACTORY, OXIDE_ACCOUNT_PAYMASTER
```

Off-mainnet only, a script accepts a CLI-prefixed raw key (`OXIDE_ACCOUNT_*_PRIVATE_KEY`) in place
of its KMS ARN; on chain-id `1` the deployer refuses a raw key.

> **Signing-access precondition.** The KMS key policy is account-root-only — it delegates to IAM,
> so a principal can `kms:Sign` only where an IAM policy grants it. Terraform grants runtime
> `kms:Sign` to the ECS task role; the operator running these scripts signs under their own SSO
> role, which must independently carry `kms:Sign` on the deployer / owner / funding key ARNs. The
> read-only steps (`--plan`, address derivation, `fund:operator` report) exercise only
> `kms:GetPublicKey`, so their success does not prove signing works — the first `--execute` is the
> canary. Funding the operator EOAs is separate — a plain token transfer that needs no KMS access.
> On the Phase-1 staging rehearsal the operator's admin SSO covers this; prod signing runs
> through the reviewer-gated ops workflow, whose CI role holds the grant.

### Funding the operator EOAs

The KMS EOAs hold the native token they spend; an externally-funded EOA (a treasury or gated
wallet) tops them up. Funding is a **plain token transfer** — the funder needs only a funded EOA
(no AWS or KMS access), and is separable from *running* the scripts, which needs `kms:Sign` (the
signing-access precondition above). The funder tops up **addresses**, never keys. Two addresses
need the token, sized from the `fund:operator` report and `deploy:erc4337 --plan` output:

- the **deployer** (also the funding wallet on staging): deploy + owner-transfer gas, plus the
  `deposit` + bundler `float` value it forwards in
  [Step 7](#step-7--fund-all-or-nothing-after-the-owner-transfer);
- the **gated owner**: the `stake` value + gas for the `onlyOwner` `addStake`.

Run the report / `--plan` first to read exact shortfalls, top up, then `--execute`. On the staging
rehearsal keep `<PER_OP_MAX_COST_WEI>` a **small test value** — left unset it defaults high (targets
are `perOpMaxCost × ops`), so a blank value silently balloons the deposit/float magnitudes.

---

## Step 0 — Machine + KMS keys

1. `cd iac/envs/<TIER> && terraform apply` provisions the `kms-signing-key` for every role
   (domainOwner, paymaster signer, bundler, deployer) and the R11 owner-transfer target, and grants
   the ECS **task role** `kms:GetPublicKey` + `kms:Sign` on the three runtime keys. (`kms:Sign` for
   the deployer/owner keys stays on the **deploy principal**, not the task role.)
2. **BYOK for the domainOwner (prod-recommended).** To keep the non-rotatable-in-practice
   domainOwner backed up under dual-control, import external material instead of AWS-generating it:
   set `byok=true` on the domainOwner key module and run `iac/scripts/kms-import-material.sh`. The
   PEM custody + dual-control ceremony is an org process, not a script step.
3. Derive each KMS EOA address (no signing — `kms:GetPublicKey` only). The output is **EIP-55
   checksummed**, so it drops straight into the handshake round-trip:

```sh
node iac/scripts/kms-eoa-address.mjs "$(terraform -chdir=iac/envs/<TIER> output -raw account_service_domain_owner_key_arn)"
# → 0xAbC…  (our domainOwner address)
```

---

## Step 1 — Image build + service shells (incremental add)

`account-service` is an **incremental add to an already-running tier**, so its ECS service + SSM
shells come up like the existing bring-up in the [tier deploy runbook](./staging-deploy-runbook.md):

1. Build the image via the tier's image-roll workflow (`services: account-service`); note the 8-char
   `<sha>`.
2. `terraform apply` with `account_service_image_tag=<sha>` and
   `account_service_track_deployed_image=false` creates the service (it crash-loops until config
   lands — the [fail-closed](#startup-preflights) design) and the `<SSM_PREFIX>/account-service/*`
   shells.
3. Seed the tier secrets (`seed-<TIER>-secrets.sh` / `validate-<TIER>-secrets.sh`): address/RPC
   params + the `OXIDE_ACCOUNT_*_KMS_KEY_ARN` values from `terraform output`. **No account-service
   raw operator keys.** `DATABASE_URL` stays `REPLACE` until
   [Step 8](#step-8--database-bootstrap--migrate); the validator auto-defers it.

---

## Step 2 — oxide domainOwner handshake (mainnet-only)

**Staging skips this** — oxide's testnet Registry is already live;
[Step 3](#step-3--point-at-the-registry--verify-domainowner) makes the domainOwner match our KMS
address in place.

On mainnet the Registry binds `domainOwner` **immutably at construction**, and oxide deploys it.
The handshake is a two-address exchange — get it wrong and `NameClaim` signing is bound to an
address we don't control, unrecoverable without redeploying the Registry:

1. We derive our prod domainOwner address (`kms-eoa-address.mjs`, Step 0) — deploy-independent.
2. Hand oxide the **EIP-55 checksummed** address. Oxide echoes it back checksummed and both sides
   confirm the round-trip **character-for-character** before oxide broadcasts.
3. Oxide deploys the mainnet Registry binding that address and returns the Registry address.
4. We seed `OXIDE_ACCOUNT_REGISTRY` and verify on-chain (Step 3) before spending anything.

> This is a hard external dependency on the prod critical path (no fallback) — coordinate the
> timeline/SLA with oxide.

---

## Step 3 — Point at the Registry + verify domainOwner

Seed `OXIDE_ACCOUNT_REGISTRY` (the tier's Registry) and confirm on-chain that its `domainOwner` is
**our** address before any deploy or spend:

```sh
cast call <OXIDE_ACCOUNT_REGISTRY> 'domainOwner()(address)' --rpc-url <RPC>
# must equal the Step-0 domainOwner address
```

- **staging cutover:** if the testnet Registry's `domainOwner` is not yet our KMS address, make it
  match — either re-import the existing domainOwner material into the KMS key, or
  `transferDomainOwnership(<our KMS addr>)` from the current owner. (`Registry.domainOwner` is
  rotatable via `transferDomainOwnership`, gated on the current owner.)
- **mainnet:** it must already equal our address from the
  [handshake](#step-2--oxide-domainowner-handshake-mainnet-only). A mismatch means the handshake
  bound the wrong address — stop.

---

## Step 4 — Deploy the stack (dry-run, then real)

`deploy:erc4337` deploys `OxideAccountFactory` then `OxidePaymaster(ENTRYPOINT, signer, bundler)` —
our paymaster-signer baked in as the immutable `_signer`, our bundler EOA as `_firstAllowedBundler`.
It preflights the EntryPoint, refuses to redeploy over a seeded live contract, and persists each
address to `.env` the instant it lands.

> **Pre-fund the deployer first.** The deploy broadcasts are gas-only, but the deployer EOA must
> hold enough native token to send them — top it up from an externally-funded EOA before this step
> (see [Funding the operator EOAs](#funding-the-operator-eoas)).

```sh
cd packages/backend/account-service

# zero-broadcast dry-run: prints the deployer nonce + predicted CREATE addresses, sends nothing
pnpm deploy:erc4337 -- --plan

# real deploy
pnpm deploy:erc4337
#   --force   staging cutover only: overwrite the seeded old oxide factory/paymaster with fresh ones
#   --resume  recover a partial deploy: reuse a seeded factory that already has code, deploy paymaster only
```

The deploys are **not atomic** (factory lands before paymaster); a paymaster-deploy failure leaves
the factory recorded, and `--resume` reuses it. On mainnet the deployer **must** be KMS (a raw
deployer key is refused on chain-id `1`).

---

## Step 5 — Verify the immutable args on-chain (between deploy and fund)

Before spending, confirm the paymaster was constructed correctly and the deployer currently owns it.
A wrong immutable `signer` strands any deposit+stake in a useless paymaster (stake is time-locked):

```sh
pnpm verify:bootstrap -- --skip-funding
# ✓ paymaster-signer      == our signer
# ✓ bundler-allowlisted   == true
# ✓ registry-domainOwner  == our domainOwner
# ✗ paymaster-owner       == deployer  (expected until Step 6 — the gate flips after the transfer)
```

`verify:bootstrap` exits non-zero on any failing row. The `paymaster-owner` row is expected to read
the deployer here; it flips to the gated owner after Step 6.

---

## Step 6 — Transfer paymaster ownership to the gated key (R11)

**Before any funds land.** `OxidePaymaster` is `Ownable2Step`; ownership moves in a transfer→accept
pair (both txs KMS-signed) so a fat-fingered address can't strand the paymaster. `transfer:ownership`
drives it: `transferOwnership(<gated>)` signed by the deployer, then `acceptOwnership()` signed by
the gated owner — idempotent, resumable (sends only the accept when a transfer is already pending),
and fails closed on an unexpected current owner.

```sh
cd packages/backend/account-service
pnpm transfer:ownership                # report-only: prints owner / pendingOwner / gated target
pnpm transfer:ownership -- --execute   # transfer → accept toward the gated owner

# verify it settled
cast call <OXIDE_ACCOUNT_PAYMASTER> 'owner()(address)' --rpc-url <RPC>          # == gated owner
cast call <OXIDE_ACCOUNT_PAYMASTER> 'pendingOwner()(address)' --rpc-url <RPC>   # == 0x0…0
```

The gated owner is the KMS `account_service_paymaster_owner_target.kms_key_arn`; when
`multisig_address` is set instead, `transfer:ownership` initiates the transfer and the Safe executes
`acceptOwnership()` from its own UI. On **prod** these broadcasts run through the reviewer-gated ops
workflow (`account-service-ops-prod.yml`, Phase 2); on the **Phase-1 staging rehearsal** they run
from laptop-SSO.

> The deployer must never own a funded paymaster — this transfer is the gate that keeps the
> `withdrawTo` drain off a routine hot key. Alert on `withdrawTo` and keep the gated owner's
> `kms:Sign` off the routine path.

---

## Step 7 — Fund (all-or-nothing, after the owner transfer)

`fund:operator` reports and optionally funds the three liveness balances, each sized
`N × perOpMaxCost`. It **fails closed on the pre-fund gate** (`signer` / `bundler` / gated `owner`)
and **all-or-nothing source preflight** — a mis-baked or untransferred paymaster never receives ETH,
and a short source aborts before the first broadcast.

```sh
# report-only (read-only, no keys)
pnpm fund:operator -- --deposit-ops 20 --float-ops 20 --stake-wei <W> --unstake-delay 86400

# execute toward the targets
pnpm fund:operator -- --execute --deposit-ops 20 --float-ops 20 --stake-wei <W> --unstake-delay 86400
```

- **deposit** → `EntryPoint.depositTo(paymaster)` (permissionless), signed by the funding wallet.
- **float** → ETH transfer to the bundler EOA, signed by the funding wallet.
- **stake** → `OxidePaymaster.addStake(delay)` (`onlyOwner`), signed by the **gated owner**. A top-up
  uses `max(current, target)` delay so `addStake` never reverts on a decreasing delay.

All actions are additive/idempotent — a re-run with targets met is a no-op.

**Funding-wallet custody.** The funding wallet holds real ETH pre-transfer — use a gated
treasury/multisig, not a laptop hot wallet, with a per-transfer limit; the recipients are fixed to
the deployed paymaster + bundler addresses. On prod the deposit+float and the stake run through the
reviewer-gated ops workflow.

---

## Step 8 — Database bootstrap + migrate

Same as the account-service DB steps in the [tier deploy runbook](./staging-deploy-runbook.md):

1. `rds-bootstrap.sh` from the bastion (`SERVICES` includes `account-service`) — idempotent; writes
   `<SSM_PREFIX>/account-service/DATABASE_URL`.
2. account-service does **not** auto-migrate on boot, and `migrate.ts` reads `DATABASE_URL` from
   `process.env` (populated only inside the running app). **Do not**
   `aws ecs execute-command … db:migrate`. Instead port-forward RDS through the bastion (SSM
   `AWS-StartPortForwardingSessionToRemoteHost`) and run the real `migrate.ts` against
   `localhost:5432` from a checkout (rewrite the SSM `DATABASE_URL` host to `localhost:5432`, keep
   `?sslmode=no-verify`). Migrations are idempotent `CREATE … IF NOT EXISTS`.

---

## Step 9 — Verify + go-live

```sh
# full gate incl. funding thresholds
pnpm verify:bootstrap -- --min-deposit-wei <W> --min-float-wei <W> --min-stake-wei <W>
```

All rows must pass (exit 0). Then flip the image tracking and re-roll:

```sh
# terraform.tfvars: account_service_track_deployed_image = true
cd iac/envs/<TIER> && terraform apply
aws ecs update-service --region <REGION> \
  --cluster <NAME_PREFIX>-cluster --service <NAME_PREFIX>-account-service \
  --force-new-deployment >/dev/null
aws ecs wait services-stable --region <REGION> \
  --cluster <NAME_PREFIX>-cluster --services <NAME_PREFIX>-account-service
curl -fsS -o /dev/null -w '%{http_code}\n' https://account.<ZONE>/health   # 200
```

Do the re-roll in a **low-traffic window or behind [`FREEZE`](#freeze--incident-response)**: a roll
briefly runs two tasks, and two bundler `NonceLock`s can collide on the shared EOA.

### Startup preflights

`/health` 200 means all three passed; a crash-loop past go-live means one didn't (check
`/ecs/<NAME_PREFIX>-account-service`):

1. EIP-7951 P-256 verify precompile live at `0x100`;
2. bundler EOA allowlisted on the paymaster;
3. `OxidePaymaster.signer` equals the paymaster-signer address.

---

## Go-live gates (mainnet-only)

Check these for prod; where a gate is a static chain property, check it **before any deploy/fund**,
not at the end:

- EIP-7951 P-256 precompile confirmed live at `0x100` on mainnet (**step-0 precondition**);
- oxide's mainnet Registry deployed and `Registry.domainOwner()` verified == our address
  (Step 2/3);
- the competitive gas fee-floor merged (funding magnitudes are meaningless on free testnet ETH);
- funding sized to mainnet `perOpMaxCost`; the funding monitor enabled (alarm-only);
- paymaster ownership transferred to the gated key and `pendingOwner()==0` (Step 6).

---

## Staging cutover (the Phase-1 rehearsal)

Migrating the **live** staging service from raw-keys + oxide's paymaster to KMS + our own paymaster
is the rehearsal that proves this runbook. Order matters — verify on-chain **before** overwriting
SSM, because a live SSM overwrite has no auto-recovery:

1. Create the staging KMS keys (Step 0) and ensure the domainOwner address matches the testnet
   Registry binding (re-import material, or `transferDomainOwnership(<newKmsAddr>)` — Step 3).
2. `deploy:erc4337 --force` (the old oxide addresses are still seeded).
3. Verify the immutable args (Step 5).
4. **Owner transfer** (Step 6), then **fund** with testnet ETH (Step 7).
5. `verify:bootstrap` on-chain **before** touching SSM.
6. Re-point `OXIDE_ACCOUNT_PAYMASTER` / `OXIDE_ACCOUNT_FACTORY` in SSM and seed the KMS ARNs; **drop
   `ALLOW_RAW_KEYS`** (coupled — never leave the service between "raw removed" and "ARN seeded").
7. Re-roll behind `FREEZE`; `/health` 200 on the owned KMS stack.

### What the rehearsal does not cover

Running this against staging proves most of the runbook, but honestly **not**:

- the **oxide handshake** (staging's Registry already exists — Step 2 is skipped);
- the **cold greenfield bring-up** (staging is a live migration, not a fresh tier +
  `track_deployed_image` flip);
- **mainnet gas magnitudes** and the **real cost of error** (testnet ETH is free).

---

## FREEZE + incident response

`FREEZE` (every mutating handler 503s; `/health` + info stay live) is the fast first response — an
ad-hoc SSM param, deliberately outside the Terraform bundle so it never trips the secret validator:

```sh
aws ssm put-parameter --region <REGION> --overwrite --type SecureString \
  --name <SSM_PREFIX>/account-service/FREEZE --value true
aws ecs update-service --region <REGION> \
  --cluster <NAME_PREFIX>-cluster --service <NAME_PREFIX>-account-service \
  --force-new-deployment >/dev/null
```

`FREEZE` alone is **not** sufficient against a live-grant / RCE compromise — pair it with:

- **Revoke the task role's `kms:Sign`** (detach/deny the role policy) so a compromised task can no
  longer sign.
- **domainOwner leak:** race a `transferDomainOwnership(<newKey>)` + `FREEZE` — it is rotatable in
  place, **not** a redeploy.
- **owner-key concern:** monitor and, if needed, `withdrawTo` the deposit to safety via the gated
  owner.

Alerting: CloudTrail/GuardDuty on `kms:Sign` volume for the owner/domainOwner keys, and on-chain
`withdrawTo` / `setBundlerAllowed` events.

### Rollback

Each ECS service has a `deployment_circuit_breaker` that auto-rolls-back a failed deployment. To
roll back by hand, re-point the service at an earlier task-definition revision
(`aws ecs update-service … --task-definition <NAME_PREFIX>-account-service:<prev>`). The deployed
factory/paymaster are immutable contracts — "rollback" of a bad stack means deploying a fresh one
and re-pointing `OXIDE_ACCOUNT_FACTORY` / `OXIDE_ACCOUNT_PAYMASTER`, not mutating the old.
