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

## KMS operator checks

The KMS address and Sepolia signing commands live in [`@obsidion/kms-ops`](../../packages/tooling/kms-ops/README.md), which uses the same KMS signer as account-service and the L2 deployer. `kms-eoa-address.mjs` and `kms-eoa-send.mjs` forward existing operator commands to that package. The BYOK import shell scripts remain here because they operate on Terraform-created KMS keys.
