# iac/scripts

Out-of-band bootstrap scripts. Things that aren't worth being declared infrastructure but need to
run _somewhere_ during the lifecycle.

## tf.sh

Per-environment terraform wrapper for the iac roots (`dns`, `launch-campaign`, `zkmoney-app`):
keeps each environment's local terraform data in its own `TF_DATA_DIR` (`.terraform-<env>`,
gitignored) so environments stay initialized side by side, injects that environment's backend
bucket/key on `init`, appends `-var environment=<env>` to the commands that take it, and defaults
`AWS_PROFILE` to `zkmoney-<env>` when unset. Local convenience only; CI uses its own scripts.

```sh
./iac/scripts/tf.sh staging launch-campaign init   # once per env per root
./iac/scripts/tf.sh staging launch-campaign apply
```

Tip: the per-env data dirs each download their own provider copies; set `plugin_cache_dir` in
`~/.terraformrc` once to share a single download between them:

```hcl
plugin_cache_dir = "$HOME/.terraform.d/plugin-cache"
```

## rds-bootstrap.sh

One-shot, idempotent provisioner for per-service Postgres databases and roles. Declared here
(not in Terraform) so we don't run the `postgresql` provider through a tunnel — run on the
bastion instead.

### Prereqs

- the app-tier foundation (`modules/app-tier/modules/core`) applied (RDS exists, master credentials in Secrets Manager — RDS-managed and
  untouchable; bastion in the private subnet).
- The bastion's SG is permitted ingress to RDS on 5432 (set up at the env root via
  `aws_security_group_rule`).
- Per-service path prefixes provisioned in SSM Parameter Store via the `service-secret` module.
  The script writes a `DATABASE_URL` SecureString parameter directly under each service's path.

### Run from the bastion

```sh
# Get the bastion ID and connect via SSM Session Manager
aws ssm start-session --target $(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/zkmoney-app output -raw bastion_instance_id)

# Inside the session
export TIER=staging
export AWS_REGION=eu-west-2
export RDS_MASTER_SECRET_ARN=$(aws secretsmanager list-secrets \
  --filters Key=name,Values=rds!cluster Key=tag-key,Values=env Key=tag-value,Values=staging \
  --query 'SecretList[0].ARN' --output text)
export RDS_ENDPOINT=<from terraform output rds_endpoint>
export RDS_PORT=5432

bash /tmp/rds-bootstrap.sh
```

Or use SSM SendCommand from CI. Either way, the script:

1. Reads master credentials from Secrets Manager (RDS-managed; can't be moved to Parameter Store).
2. For each service in its `SERVICES` array:
   - Creates the database if missing.
   - Creates the LOGIN role + a freshly generated password if the role is missing.
   - Grants `CONNECT` and full `public` schema rights on the database to the role.
   - Writes `DATABASE_URL` as a SecureString parameter at
     `/obsidion/<tier>/<service>/DATABASE_URL`.
3. Skips work that's already done (idempotent).

Passwords are only generated on first creation. Re-running does not rotate.

### Adding a new DB-backed service

Edit the `SERVICES` array at the top of the script. Append `"<dashed-slug>:<postgres_underscored>"`.
Re-run.

### Drift

Not tracked. The script is the source of truth. If someone manually drops a role, you find out when
the service can't connect. Mitigation: read the script before reasoning about who has access.

## cloud-console-reader.sh

Creates the restricted read-only login a console uses to read error reports from one zkmoney-api
database, and records the database's verified environment. Run it once per database after the
zkmoney-api migrations.
[docs/cloud-console-read-contract.md](../../docs/cloud-console-read-contract.md#provisioning-a-reader)
lists the required administrator privileges, inputs and database-wide effects.

## cloud-console-reader-secret.sh

Creates or rotates one tier's cloud-console reader login and writes its credential to SSM. It generates the password, runs `cloud-console-reader.sh`, and writes the SecureString with the reader KMS key. Run it from a workstation through the bastion port forward, with the operator's own AWS and Postgres administrator credentials. An SSM rotation lock keeps two runs for one reader role from overlapping. Inputs, the rotation procedure and the stale-lock recovery are in `iac/modules/app-tier/modules/cloud-console-reader/README.md`. `cloud-console-reader-secret.test.mjs` runs the script against stub `aws` and provisioner commands: `node --test 'iac/scripts/*.test.mjs'`.

## kms-eoa-address.mjs

Derives the Ethereum address of a KMS-backed EOA from its `kms-signing-key` ARN. Run after
`terraform apply` to find out:

- which address to fund with ETH (so the relayer can pay gas)
- which address to register on-chain (so the ENS resolver recognizes the gateway's CCIP-Read
  signature)

KMS doesn't give you an EOA; it gives you a keypair. The address is just
`keccak256(uncompressed_pubkey)[-20:]`. This script does the math.

### Usage

This was used for the retired bridge-relayer L1 EOA and ens-gateway CCIP-Read signer. Keep the helper for historical key audits; no live service in this branch should require those outputs.

Prints the 0x-prefixed Ethereum address to stdout. Requires `aws` CLI on PATH and standard AWS
credential resolution (profile / env / SSO / IMDS). Imports `keccak256` from `viem` (already in the
workspace).

## kms-eth.mjs

Library, not a CLI. Turns a `kms-signing-key` into a viem account: signs the tx digest via
`aws kms sign`, parses the DER signature, normalizes s per EIP-2, and recovers `yParity` by matching
the derived address. Exports `createKmsAccount`, `deriveKmsAddress`, `resolveRegion`. Used by
`kms-eoa-send.mjs`; import it if you need a KMS-backed account elsewhere.

Handles: legacy / EIP-2930 / EIP-1559 transactions, EIP-4844 blob txs (signs the body without
sidecars), EIP-7702 authorizations (`signAuthorization`), and EIP-191 / EIP-712 message signing.
`aws kms sign` calls retry with exponential backoff on throttling and transient KMS faults;
non-retryable errors (AccessDenied, KMSInvalidState) fail fast.

## kms-eoa-send.mjs

End-to-end signing test: send ETH from a KMS-backed EOA on **Sepolia**. Proves the key can sign and
broadcast a real transaction.

```sh
# AWS-generated key (usable right after apply)
SEPOLIA_RPC_URL=https://… \
node iac/scripts/kms-eoa-send.mjs \
  "$(TF_DATA_DIR=.terraform-prod terraform -chdir=iac/zkmoney-app output -raw eoa_key_arn)" 0xRecipient 0.001

# BYOK key — import material FIRST (else KMSInvalidStateException)
SEPOLIA_RPC_URL=https://… \
node iac/scripts/kms-eoa-send.mjs \
  "$(TF_DATA_DIR=.terraform-prod terraform -chdir=iac/zkmoney-app output -raw byok_eoa_key_arn)" 0xRecipient 0.001
```

`SEPOLIA_RPC_URL` defaults to a public node; override for a paid endpoint. The script refuses to
send if the RPC's chainId isn't Sepolia (these are prod keys) and if the balance can't cover the
transfer. tx hash goes to stdout, progress to stderr.

## Moving KMS signing off a laptop — before you rely on it

These scripts work under an operator's admin credentials. A running service needs more:

- **Grant `kms:Sign` to the runtime principal.** The `kms-signing-key` policy is account-root only
  (per-service `kms:Sign` is granted out-of-band by design). A task/Lambda role that isn't granted
  `kms:Sign` + `kms:GetPublicKey` on the key fails **every** signature with AccessDenied. Grant it
  via a key grant or an IAM policy on the role.
- **Manage nonces.** `kms-eoa-send.mjs` fetches the nonce per call, which is fine sequentially.
  Concurrent sends from one EOA collide (`nonce too low` / replacement-underpriced) — a real signer
  needs a nonce allocator (single-flight, or a tracked counter).
- **Single-region key.** Both keys are eu-west-2 only; a regional KMS outage stops signing. Use a
  KMS Multi-Region key if signing must survive one.
- **BYOK material lifecycle.** A BYOK key whose imported material is deleted reverts to
  `PendingImport` and can't sign until re-imported from the offline PEM. AWS-generated keys can't
  hit this.
