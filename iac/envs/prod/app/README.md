# envs/prod

**The mainnet tier.** This root is a **thin instantiation of `iac/modules/backend-tier`** —
the same module `envs/staging/app` runs, with prod-shaped inputs (`backend-tier.tf`): HA NAT +
multi-AZ RDS, on-demand FARGATE only, `x-origin-verify` origin lockdown, `create_parameters=false`
secrets (no value ever enters TF state), a KMS-backed domainOwner instead of staging's raw key, and
only account-service enabled — email-registry, paylink, zkmoney-api, and config-service are gated
off until they launch here. The zk.money zone lives in the prod account (managed by
`iac/envs/prod/core`), so DNS is in-account — no cross-account plays like the dev/staging delegated
subzones.

What stays in this root besides the module call: `admin-role.tf` (the `github-actions-admin-prod`
OIDC role + its permissions boundary — account-level IAM, not tier shape) and the tfvars interface
(`variables.tf`).

Bring-up needs image builds, DB bootstrap, secret seeding, and on-chain key registration — the
full sequence is `iac/docs/prod-deploy-runbook.md`. `publish_dns = false` keeps a pre-launch
bring-up publicly undiscoverable (services stand up on `*.cloudfront.net` only; the wildcard ACM
cert is still issued and visible in CT logs).

## The key: the domainOwner KMS secp256k1 signer

account-service (DESIGN.md §3.5) holds one operator signing key, and prod holds it in KMS
(`domain_owner_key_mode = "kms"`) — one `ECC_SECG_P256K1` / `SIGN_VERIFY` BYOK key via
`modules/lib/kms-signing-key`, created inside the tier module. KMS never gives you an address; it's
*derived* from the public key after apply (`iac/scripts/kms-eoa-address.mjs`).

| key | role | `byok` | why |
|---|---|---|---|
| `domain_owner` | signs EIP-712 `NameClaim` | `true` | non-rotatable root key → hold an offline backup + pre-register its address on the Registry before the service runs |

The module key policy is **account-root only**, so the account-service task role needs an
identity-policy grant to sign — the tier module attaches `kms:Sign` + `kms:GetPublicKey` to it.
Without it every operation fails `AccessDenied`.

### 1. Apply

Run with **prod-account** credentials.

```bash
# state bucket (skip if it already exists):
iac/scripts/bootstrap-tfstate.sh obsidion-tfstate-prod --account <PROD_ACCOUNT_ID>

cd iac/envs/prod/app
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
  --key-id "$(terraform -chdir=iac/envs/prod/app output -raw domain_owner_alias)" \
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
  "$(terraform -chdir=iac/envs/prod/app output -raw domain_owner_key_arn)"
```

Then, once the mainnet contracts are deployed: authorize the domainOwner's
address to sign `NameClaim` on the `Registry`.

### 4. Wire the key + Pimlico credentials into account-service

The KMS ARN is **not secret** — the tier module sets it as a plain task env var
(`OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN`).

Sponsorship + bundling need the Pimlico credentials in SSM (no shells exist —
prod runs `create_secret_parameters=false`), seeded by `iac/scripts/seed-prod-secrets.sh`:
`OXIDE_ACCOUNT_PIMLICO_API_KEY` and `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`.
Create the sponsorship policy in the Pimlico dashboard first — it is the spend
cap for every sponsored onboarding op.

## Database bootstrap

The tier module creates RDS, the **bastion**, and the bastion→RDS ingress rule.
Per-service databases, LOGIN roles, and the `DATABASE_URL` SSM values are created
**out-of-band** by `iac/scripts/rds-bootstrap.sh` (run on the bastion via SSM
Session Manager with `TIER=prod`). Terraform never creates the per-service DB or
the `DATABASE_URL` parameter.
