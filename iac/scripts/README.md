# iac/scripts

Out-of-band bootstrap scripts. Things that aren't worth being declared infrastructure but need to
run _somewhere_ during the lifecycle.

## rds-bootstrap.sh

One-shot, idempotent provisioner for per-service Postgres databases and roles. Declared here
(not in Terraform) so we don't run the `postgresql` provider through a tunnel — run on the
bastion instead.

### Prereqs

- `core-backend` applied (RDS exists, master credentials in Secrets Manager — RDS-managed and
  untouchable; bastion in the private subnet).
- The bastion's SG is permitted ingress to RDS on 5432 (set up at the env root via
  `aws_security_group_rule`).
- Per-service path prefixes provisioned in SSM Parameter Store via the `service-secret` module.
  The script writes a `DATABASE_URL` SecureString parameter directly under each service's path.

### Run from the bastion

```sh
# Get the bastion ID and connect via SSM Session Manager
aws ssm start-session --target $(terraform -chdir=iac/envs/staging output -raw bastion_instance_id)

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

## kms-eoa-address.mjs

Derives the Ethereum address of a KMS-backed EOA from its `kms-signing-key` ARN. Run after
`terraform apply` to find out:

- which address to fund with ETH (so the relayer can pay gas)
- which address to register on-chain (so the ENS resolver recognizes the gateway's CCIP-Read
  signature)

KMS doesn't give you an EOA; it gives you a keypair. The address is just
`keccak256(uncompressed_pubkey)[-20:]`. This script does the math.

### Usage

```sh
# bridge-relayer L1 EOA
node iac/scripts/kms-eoa-address.mjs \
  $(terraform -chdir=iac/envs/staging output -raw bridge_relayer_l1_eoa_key_arn)

# ens-gateway CCIP-Read signer
node iac/scripts/kms-eoa-address.mjs \
  $(terraform -chdir=iac/envs/staging output -raw ens_gateway_signing_key_arn)
```

Prints the 0x-prefixed Ethereum address to stdout. Requires `aws` CLI on PATH and standard AWS
credential resolution (profile / env / SSO / IMDS). Imports `keccak256` from `viem` (already in the
workspace).
