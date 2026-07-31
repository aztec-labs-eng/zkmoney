# envs/prod

**The seed of the mainnet tier.** This root now defines the shared foundation
(`core.tf` — zk.money zone + edge/ALB certs, VPC, ALB, RDS, ECS cluster, ECR,
CloudFront WAF), the operator key material + SSM shells (`secrets.tf`), the
bastion for DB bootstrap (in `core.tf`), the address registry (`address-registry.tf`),
and the two ECS services: **email-registry** + its JWK
cron (`email-registry.tf`) and **account-service** (`account-service.tf`). The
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
`desired_count = 1` (autoscaling disabled, on-demand FARGATE); the service is
per-request stateless — bundling is Pimlico-hosted. Its CloudFront edge forwards
`x-app-attest-assertion` (load-bearing for the App-Attest gate).

Sponsorship + bundling run through Pimlico: the API key + sponsorship-policy id
are SSM SecureStrings under `/obsidion/prod/account-service/` (seeded by
`iac/scripts/seed-prod-secrets.sh`; the policy, configured in the Pimlico
dashboard, is the spend cap). The one signer — the **domainOwner** — is the KMS
key below, wired as the `OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN` env var, with
the `kms:Sign` grant on the task role. `ENABLED_SERVICES` defaults to
`"domain,paymaster,bundler"`; a cold bring-up passes `"domain"` until the
Pimlico credentials are seeded. `OXIDE_ACCOUNT_CHAIN_ID=1` (mainnet).

## The key: the domainOwner KMS secp256k1 signer

account-service (DESIGN.md §3.5) holds one operator signing key, and it lives
in KMS here — one `ECC_SECG_P256K1` / `SIGN_VERIFY` key via
`../../modules/kms-signing-key`. KMS never gives you an address; it's *derived*
from the public key after apply (`iac/scripts/kms-eoa-address.mjs`).

| module | role | `byok` | why |
|---|---|---|---|
| `module.account_service_domain_owner` | signs EIP-712 `NameClaim` | `true` | non-rotatable root key → hold an offline backup + pre-register its address on the Registry before the service runs |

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

The domainOwner key sits in `PendingImport` and `kms:Sign` fails until you
import material (step 2).

### 2. Import the domainOwner material (BYOK)

Do it whenever you're ready; until then the domainOwner key stays in
`PendingImport` and the account-service `domain` sub-service can't be enabled.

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

### 3. Derive the address and wire it on-chain

```bash
node iac/scripts/kms-eoa-address.mjs \
  "$(terraform -chdir=iac/envs/prod output -raw domain_owner_key_arn)"
```

Then, once the mainnet contracts are deployed: authorize the domainOwner's
address to sign `NameClaim` on the `Registry`.

### 4. Wire the key + Pimlico credentials into account-service

The KMS ARN is **not secret** — it is set as a plain task env var from the
Terraform output (`account-service.tf`):

```
OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN = <domain_owner_key_arn>
```

Sponsorship + bundling need the Pimlico credentials in SSM (no shells exist —
prod runs `create_parameters=false`), seeded by `iac/scripts/seed-prod-secrets.sh`:
`OXIDE_ACCOUNT_PIMLICO_API_KEY` and `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`.
Create the sponsorship policy in the Pimlico dashboard first — it is the spend
cap for every sponsored onboarding op.

The remaining account-service SSM keys (`OXIDE_ACCOUNT_REGISTRY` / `FACTORY` /
`L1_RPC_URL`, and `DATABASE_URL`) are added to `local.secrets` when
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
