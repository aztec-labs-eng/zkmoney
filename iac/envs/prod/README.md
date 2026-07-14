# envs/prod

**The seed of the mainnet tier.** This root now defines the shared foundation
(`core.tf` — zk.money zone + edge/ALB certs, VPC, ALB, RDS, ECS cluster, ECR,
CloudFront WAF), the operator key material + SSM shells (`secrets.tf`), the
bastion for DB bootstrap (in `core.tf`), the address registry (`address-registry.tf`),
and the three ECS services: **fees** (`fees.tf`), **email-registry** + its JWK
cron (`email-registry.tf`), and **account-service** (`account-service.tf`). The
zk.money zone lives in the prod account (managed by `iac/dns`), so DNS is
in-account — no cross-account plays like the dev/staging delegated subzones.
(Staging's serverless paylink stack is not mirrored here.) **Nothing is applied
yet**; bring-up needs image builds, DB bootstrap, secret seeding, and on-chain
key registration — see the per-section notes and "When this gets built out".

## Address registry (`address-registry.tf`)

S3 + CloudFront static store for contract-address JSON, served at
`addresses.zk.money` (shared wildcard edge cert from `core.tf`). It has no
container/DB/ALB and doesn't touch the ECS foundation. Populated out-of-band by
the contract-deploy workflow uploading `addresses/*.json` (a prod deploy-contracts
workflow is a separate future piece). Prod services read the raw CloudFront
domain via the `address_registry_url` output, same as staging. Requires the
zk.money zone to exist in the prod account (the `core.tf` data source resolves it).

## fees (`fees.tf`)

Fee-payment service — the first ECS service, so it rides on `core.tf`'s
foundation (VPC/ALB/ECS cluster/ECR/WAF) and the shared edge cert. No DB, no
service-specific secrets: it reads `/common/` (`L1_RPC_URL`, `FPC_PASSWORD`, …)
plus a plain `ADDRESS_REGISTRY_URL` env var. Served at `fees.zk.money`.
`NETWORK` is set to `mainnet` (the prod L2 network) — flip to `testnet` in
`fees.tf` to bring prod up on testnet first.

Bring-up (same chicken-and-egg as staging): build the image → push to the
IMMUTABLE ECR as `fees-<sha>` → apply with `fees_image_tag` pinned to that SHA
→ seed the `/common/` SSM shells → the service goes healthy once the address
registry is published. Then flip to CI ownership via `track_deployed_image`. A
`deploy-prod` build/push/roll workflow (the current one is a stub) is still to
come.

## email-registry (`email-registry.tf`)

Email-verification service (port 5010, DB-backed) plus an hourly **JWK cron**
(EventBridge → Fargate, same image / different entrypoint) that publishes
Google's JWK set into the EmailRegistry contract. `DATABASE_URL` is bootstrapped
out-of-band (see Database bootstrap below). Served at `email-registry.zk.money`.

**Not built:** the Mailgun async-delivery path (SQS queue + consumer). Staging
declares a `mailgun-deliver` secret bundle but never wires the SQS modules to any
service (they're unused repo-wide), so prod mirrors that — HTTP + cron only. If
prod needs outbound email via the async path, that's a net-new build.

## account-service (`account-service.tf`)

L1 ERC-4337 onboarding operator (port 5060), served at `account.zk.money`.
**Singleton** (`desired_count = 1`, autoscaling disabled, on-demand FARGATE) —
the bundler serializes its L1 nonce in-process. Its CloudFront edge forwards
`x-app-attest-assertion` (load-bearing for the App-Attest gate).

Diverges from staging (which used raw keys): the two signers are the **KMS keys**
below, wired as `OXIDE_ACCOUNT_{DOMAIN_OWNER,PAYMASTER_SIGNER}_KMS_KEY_ARN` env
vars, with the `kms:Sign` grant on the task role. Only the **bundler** stays a
raw hot key in SSM (so `ALLOW_RAW_KEYS=true` remains). `ENABLED_SERVICES`
defaults to `"domain"` — the phased bring-up (App-Attest first, zero funds at
risk); flip to `"domain,paymaster,bundler"` after. `OXIDE_ACCOUNT_CHAIN_ID=1`
(mainnet).

## The keys: two KMS secp256k1 signers for account-service

account-service (DESIGN.md §3.5) has three operator roles. The two
**signing-only** ones live in KMS here; the **bundler** EOA broadcasts
`handleOps` and manages an in-process nonce on the hot path, so it stays a raw
hot key in SSM (`ALLOW_RAW_KEYS`) and lands with the ECS service later — not in
this root.

Both keys use `../../modules/kms-signing-key` → one `ECC_SECG_P256K1` /
`SIGN_VERIFY` key each. KMS never gives you an address; it's *derived* from the
public key after apply (`iac/scripts/kms-eoa-address.mjs`).

| module | role | `byok` | why |
|---|---|---|---|
| `module.account_service_domain_owner` | signs EIP-712 `NameClaim` | `true` | non-rotatable root key → hold an offline backup + pre-register its address on the Registry before the service runs |
| `module.account_service_paymaster_signer` | signs EIP-191 sponsorship | `false` | rotatable via `OxidePaymaster.setSigner` → no backup needed; AWS-generated is non-extractable |

The module key policy is **account-root only**, so the account-service task role
needs an identity-policy grant to sign — `account-service.tf` attaches a
`kms:Sign` + `kms:GetPublicKey` policy to it
(`aws_iam_role_policy.account_service_kms_sign`). Without it every operation
fails `AccessDenied`.

### 1. Apply

Run with **prod-account** credentials.

```bash
# state bucket (skip if iac/iam/prod already created it — same bucket):
iac/scripts/bootstrap-tfstate.sh obsidion-tfstate-prod --account <PROD_ACCOUNT_ID>

cd iac/envs/prod
terraform init
terraform apply
```

The paymaster-signer key is usable immediately. The domainOwner key sits in
`PendingImport` and `kms:Sign` fails until you import material (step 2).

### 2. Import the domainOwner material (BYOK)

Independent of the PoC teardown and the paymaster key — do it whenever you're
ready; until then the domainOwner key stays in `PendingImport` and the
account-service `domain` sub-service can't be enabled.

Import the **existing** domainOwner key — the secp256k1 key that is (or will be)
authorized to sign `NameClaim` on the Registry. Do **not** generate a fresh one:
the on-chain authorization binds a specific address, so the imported material
must be that exact key.

**Raw hex key** (`0x…`, the form `cast wallet new` prints) — use the wrapper. It
converts the scalar to a PKCS#8 PEM and imports it in one step; run from the repo
root and it defaults to the domainOwner key, reading the key from a hidden prompt
(never a CLI arg, so it can't leak via `ps`/history):

```bash
iac/scripts/kms-import-hex.sh                 # prompts for the key
# or pipe it:  echo 0x… | iac/scripts/kms-import-hex.sh
```

**PEM key** — pass it to the base importer. A SEC1 PEM
(`-----BEGIN EC PRIVATE KEY-----`) converts once with
`openssl pkcs8 -topk8 -nocrypt -in <key>.pem -out domain-owner.pem`; a PKCS#8 PEM
(`-----BEGIN PRIVATE KEY-----`) is used directly:

```bash
iac/scripts/kms-import-material.sh \
  --key-id "$(terraform -chdir=iac/envs/prod output -raw domain_owner_alias)" \
  --priv-pem ./domain-owner.pem
```

Either path prints the derived Ethereum address on success — **confirm it matches
the expected domainOwner** (the address authorized on the Registry). The importer
validates the curve is secp256k1 and refuses anything else. Any key material you
materialize is a copy of a key you already hold — `*.pem` is gitignored, but
remove the local copy after import and keep your offline backup as source of truth.

### 3. Derive each address and wire it on-chain

```bash
for key in domain_owner_key_arn paymaster_signer_key_arn; do
  node iac/scripts/kms-eoa-address.mjs \
    "$(terraform -chdir=iac/envs/prod output -raw $key)"
done
```

Then, once the mainnet contracts are deployed:

- **domainOwner** — authorize its address to sign `NameClaim` on the `Registry`.
- **paymaster-signer** — `OxidePaymaster.setSigner(<addr>)` so the on-chain
  signer matches (the account-service startup preflight fails closed otherwise).

### 4. Wire the keys into account-service

The two KMS ARNs are **not secret** — set them as plain task env vars from the
Terraform outputs when the ECS service is defined:

```
OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN     = <domain_owner_key_arn>
OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN = <paymaster_signer_key_arn>
```

The bundler stays a raw hot key. Its SSM shell is **pre-created** at
`/obsidion/prod/account-service/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY` (value
`REPLACE`, by `module.secrets`); seed it out-of-band (run the service with
`ALLOW_RAW_KEYS=true`). It's rotatable, so **generate a fresh key** for prod
rather than reusing one — apply first so the shell exists, then overwrite it:

```bash
# fresh secp256k1 EOA — captured into vars, key never printed
NEW=$(cast wallet new --json)
BUNDLER_ADDR=$(echo "$NEW" | jq -r '.[0].address')
BUNDLER_PK=$(echo "$NEW"  | jq -r '.[0].private_key')
echo "bundler EOA: $BUNDLER_ADDR"   # fund with L1 gas + allowlist on OxidePaymaster
aws ssm put-parameter --overwrite --type SecureString --region eu-west-2 \
  --name /obsidion/prod/account-service/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY --value "$BUNDLER_PK"
unset NEW BUNDLER_PK
```

To seed an **existing** key instead, prompt for it (no generation):

```bash
read -rs -p "bundler key: " PK; echo
aws ssm put-parameter --overwrite --type SecureString --region eu-west-2 \
  --name /obsidion/prod/account-service/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY --value "$PK"; unset PK
```

Before enabling the `bundler` sub-service: fund the bundler EOA with L1 gas and
allowlist it on `OxidePaymaster` (`setBundlerAllowed`, or
`packages/backend/account-service/scripts/allowlist-bundler.ts`) — the startup
preflight fails closed until it's allowlisted.

The remaining account-service SSM keys (`OXIDE_ACCOUNT_REGISTRY` / `FACTORY` /
`PAYMASTER` / `L1_RPC_URL`, and `DATABASE_URL`) are added to `local.secrets` when
the ECS service is built out.

## Database bootstrap (`core.tf`)

`core.tf` creates RDS, the **bastion**, and the bastion→RDS ingress rule.
Per-service databases, LOGIN roles, and the `DATABASE_URL` SSM
values are created **out-of-band** by `iac/scripts/rds-bootstrap.sh` (run on the
bastion via SSM Session Manager with `TIER=prod`) — its SERVICES list already
covers email-registry + account-service. Terraform never creates the per-service
DB or the `DATABASE_URL` parameter (that's why `DATABASE_URL` is only a
placeholder shell in `secrets.tf`, and account-service doesn't declare it at all).

## Tearing down the KMS PoC

The KMS-signing PoC (`module.eoa` / `module.eoa_byok`) is **removed from the
config**. Apply #1 first dropped their deletion window 30 → 7 (a state-only
update; the AWS minimum — there is no immediate delete), so the apply that drops
the blocks schedules the two keys for **7-day** deletion.

The BYOK PoC key's funded EOA (~1.9 SepETH) is preserved offline — its private
key is backed up outside KMS — so deleting the KMS key doesn't lose the funds.
(Optional: `aws kms disable-key` / `delete-imported-key-material` to neutralize
them immediately rather than waiting out the window.)

The account-service keys keep the module default **30-day** window.

## When this gets built out into the real mainnet env

After `envs/staging/` reaches its target shape and runs cleanly for at least one
full release cycle, copy the staging root in here as a starting point and
tighten:

- `allowed_refs` to `["refs/tags/v*"]` only — no branch deploys.
- A `required_reviewers` GitHub environment configured out-of-band.
- `recovery_window_in_days = 30` on every secret (vs. 7 elsewhere).
- A separate AWS account if the org has one — the per-env-folder pattern
  composes cleanly with separate accounts via different `provider "aws"`
  profiles.

Keep the `account_service_*` key blocks above when you do; don't let a
staging-root copy silently clobber them.
