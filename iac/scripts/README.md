# iac/scripts

Operator scripts for the jobs Terraform does not do: running Terraform per tier, creating state buckets, writing secrets, bootstrapping databases, and working with KMS signing keys. Run them from the repository root.

| Script | Does | When | Needs |
| --- | --- | --- | --- |
| [`tf.sh`](#tfsh) | Runs Terraform for one tier of an app root | Any local plan or apply | `terraform`, SSO login |
| [`lock-providers.sh`](#lock-providerssh) | Regenerates every root's `.terraform.lock.hcl` | Moving a provider version | `terraform` |
| [`bootstrap-tfstate.sh`](#bootstrap-tfstatesh) | Creates a Terraform state bucket | Once per account | `aws` |
| [`seed-secrets.sh`](#seed-secretssh) | Writes SSM secrets from the manifest | Bring-up, adding or rotating a secret | `aws`, `jq`, `openssl`, `cast` |
| [`validate-secrets.sh`](#validate-secretssh) | Fails if a required secret is missing | Before a deploy (CI runs it too) | `aws`, `jq` |
| [`rds-bootstrap.sh`](#rds-bootstrapsh) | Creates per-service databases and logins, writes `DATABASE_URL` | Bring-up, adding a DB-backed service | Runs on the bastion |
| [`cloud-console-reader-secret.sh`](#cloud-console-reader-secretsh) | Creates or rotates the console's read-only login and stores it | Enabling or rotating the cloud-console reader | `aws`, `jq`, `openssl`, `psql`, `python3` |
| `cloud-console-reader.sh` | Creates the read-only login in one transaction | Called by the script above | `psql` |
| [`kms-eoa-address.mjs`](#kms-eoa-addressmjs) | Prints the Ethereum address of a KMS key | After creating a signing key | `node`, `aws` |
| [`kms-eoa-send.mjs`](#kms-eoa-sendmjs) | Sends Sepolia ETH from a KMS key, as a signing test | Proving a key can sign | `node`, `aws` |
| `kms-eth.mjs` | Library: a viem account backed by KMS | Imported by other scripts | |
| [`kms-import-material.sh`](#kms-import-materialsh), [`kms-import-hex.sh`](#kms-import-hexsh) | Import your own key into a BYOK KMS key | Only for keys created with `byok = true` | `aws`, `jq`, `node`, `openssl` |
| `lambda-stub.zip` | Placeholder Lambda code | Default for a new svc proxy Lambda; the publish script ships the real code | |

## tf.sh

```text
iac/scripts/tf.sh <dev|staging|prod> <launch-campaign|zkmoney-app> <terraform args...>
```

- Picks the state bucket and key, and passes them on `init`.
- Runs `init` with `-lockfile=readonly`. `init -upgrade` is the one exception; run [`lock-providers.sh`](#lock-providerssh) after it and commit the locks.
- Keeps each tier's local data in `.terraform-<env>` (gitignored), so all tiers stay initialized side by side.
- Sets `AWS_PROFILE=zkmoney-<env>` unless you set one.
- Adds `-var environment=<env>` to `plan`, `apply`, `destroy`, `refresh`, `import` and `console`.

```sh
iac/scripts/tf.sh staging zkmoney-app init
iac/scripts/tf.sh staging zkmoney-app plan
iac/scripts/tf.sh prod launch-campaign output -raw site_url
iac/scripts/tf.sh dev zkmoney-app state list
```

Account roots are not supported; use plain `terraform` there. CI does not use this script (it uses `.github/scripts/tf-plan.sh` and `tf-apply.sh`).

## lock-providers.sh

```sh
iac/scripts/lock-providers.sh            # re-record checksums, keep the pinned versions
iac/scripts/lock-providers.sh --upgrade  # move to the newest versions the constraints allow
```

Rewrites the `.terraform.lock.hcl` of all five roots. Needs the registry, not AWS credentials. Commit what it writes. CI's `tf-check.sh` inits every root against its lock, so a missing or stale lock fails the PR.

Locks record `linux_amd64` and `darwin_arm64`. The `zh:` checksums already cover every platform; `darwin_arm64` is there so an operator's own `init` does not rewrite the tracked file.

## bootstrap-tfstate.sh

```text
iac/scripts/bootstrap-tfstate.sh <bucket-name> [region] [--account <id>]
```

Creates the bucket with public access blocked, encryption, versioning and owner-enforced objects. Idempotent. `--account` aborts if your credentials are for another account. Region defaults to `eu-west-2`.

```sh
AWS_PROFILE=zkmoney-dev iac/scripts/bootstrap-tfstate.sh zkmoney-tfstate-dev eu-west-2 --account 537528034684
```

## seed-secrets.sh

```text
iac/scripts/seed-secrets.sh <env> [--rotate <path>]
```

Walks [`iac/secrets/manifest.json`](../secrets/README.md) for the tier. Generates keys and passwords, prompts for the rest, and skips values that are already set. `--rotate <path>` replaces exactly one value. Region and SSM prefix come from `targets/<env>.json`. Generated values are also written to a `0600` backup file; store it safely, then delete it.

```sh
iac/scripts/seed-secrets.sh staging
iac/scripts/seed-secrets.sh staging --rotate zkmoney-api/METRICS_KEY
```

## validate-secrets.sh

```text
TIER=<env> [AWS_REGION=...] iac/scripts/validate-secrets.sh
```

Fails if any required manifest key is missing, empty or `REPLACE`, or a mirror differs from its source. `DATABASE_URL` is reported as deferred until `rds-bootstrap.sh` writes it. Also runs the metrics policy check. Deploys run it in `prepare`.

## rds-bootstrap.sh

Creates one database and login per service, the `zkmoney_reporting` group role, and writes `/obsidion/<tier>/<service>/DATABASE_URL`. It runs on the bastion so Terraform never needs a network path to RDS.

| Service | Database |
| --- | --- |
| `account-service` | `account_service` |
| `zkmoney-api` | `zkmoney_api` |

Inputs: `TIER`, `AWS_REGION`, `RDS_MASTER_SECRET_ARN`, `RDS_ENDPOINT`, `RDS_PORT` (default 5432). Steps: [Stand up a tier](../docs/stand-up-a-tier.md#6-create-the-service-databases).

- Idempotent. Passwords are generated only when a login is first created; re-runs never rotate.
- To add a service, append `"<service-name>:<db_name>"` to `SERVICES` and re-run.
- Not tracked as state: if someone drops a role by hand, you find out when the service cannot connect.

## cloud-console-reader-secret.sh

```text
iac/scripts/cloud-console-reader-secret.sh [--rotate]
```

Generates a password, runs `cloud-console-reader.sh`, and writes the credential to SSM encrypted with the reader key, under a rotation lock. Inputs, rotation and stale-lock recovery: [cloud-console-reader module](../modules/app-tier/modules/cloud-console-reader/README.md#write-or-rotate-the-credential).

`cloud-console-reader.sh` exits `0` when committed, `3` when it refused before starting `psql`, and `4` or anything else when the outcome is unknown.

## kms-eoa-address.mjs

```sh
node iac/scripts/kms-eoa-address.mjs "$(iac/scripts/tf.sh staging zkmoney-app output -raw domain_owner_alias)"
```

Prints the `0x` address of a secp256k1 KMS key: `keccak256(public key)[-20:]`. Use it to authorize account-service's domain owner on the `Registry`. Region comes from the ARN, else `AWS_REGION`, else `eu-west-2`.

## kms-eoa-send.mjs

```sh
SEPOLIA_RPC_URL=https://... node iac/scripts/kms-eoa-send.mjs \
  "$(iac/scripts/tf.sh staging zkmoney-app output -raw domain_owner_key_arn)" 0x<recipient> 0.001
```

Sends ETH on Sepolia to prove a key can sign. It refuses any chain other than Sepolia and checks the balance first. Prints the transaction hash.

## kms-import-material.sh

```sh
iac/scripts/kms-import-material.sh --key-id alias/<key-alias> --priv-pem ./key.pem [--region eu-west-2]
```

Imports a PKCS#8 secp256k1 private key into a KMS key created with `byok = true`, then prints its address. Back up the PEM offline first: if the imported material is ever deleted, the key cannot sign until you import it again. No current key uses BYOK; the domain-owner keys are AWS-generated.

## kms-import-hex.sh

```sh
iac/scripts/kms-import-hex.sh [--key-id <alias|id|arn>] [--region <region>]
```

Same as above for a raw hex key (the form `cast wallet new` prints), read from a hidden prompt or stdin. Without `--key-id` it targets prod's domain-owner alias.

## Signing from a service with KMS

The scripts run with your admin credentials. A service needs more:

- **Grant `kms:Sign` and `kms:GetPublicKey`** to its task role. The key policy grants only the account root. account-service's grant is in `iac/modules/app-tier/account-service.tf`.
- **Manage nonces.** Concurrent sends from one address collide. A real signer needs a nonce allocator.
- **Plan for a regional outage.** Keys are `eu-west-2` only. Use a multi-region key if signing must survive one.
