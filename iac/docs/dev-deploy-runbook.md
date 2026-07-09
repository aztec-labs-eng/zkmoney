# Dev tier deploy runbook

From an empty AWS account to a working dev tier. The dev tier is a single EC2 compose host plus S3/CloudFront address registry. The retired `ens-gateway`, `bridge-relayer`, and `l1-bridge` stack is not part of this bring-up; L1 contracts are oxide-owned on testnet and local-only when `deploy.ts --deployL1` targets `sandbox`.

## Prerequisites

- AWS account, `aws` CLI configured for `eu-west-2`.
- `openssl` for Aztec field-element keys.
- `jq`, `pnpm` 9.14.4, Node >= 22.
- Dev hosted zone `dev.zk.money` exists in the dev account with NS delegation from the parent zone (see `iac/envs/dev/README.md` Phase 0).
- TF remote-state bucket `obsidion-tfstate-dev` exists in `eu-west-2`.
- Workflow files land on the default branch so `workflow_dispatch` surfaces them.

## Step 0 — Create SSM parameter shells

```sh
cd iac/envs/dev
terraform init
terraform apply -target=module.secrets
```

This creates one SecureString per env-var under `/obsidion/dev/<service>/<KEY>`, each populated with `REPLACE`. Terraform ignores later value changes so it will not clobber pasted secrets.

## Step 1 — Mint secrets

`ADMIN_SECRET_KEY` parses via `Fr.fromString` and must be below the BN254 scalar modulus. Force a leading zero byte:

```sh
printf '0x00%s\n' "$(openssl rand -hex 31)"
```

Mint `L1_PRIVATE_KEY` and `DEPLOYER_PRIVATE_KEY` with `cast wallet new --json` or an equivalent secp256k1 wallet tool, then fund the derived addresses with Sepolia ETH. `L1_PRIVATE_KEY` pays contract-deploy L1 gas; `DEPLOYER_PRIVATE_KEY` is the deploy EOA used by the deploy workflow where needed.

For random passwords:

```sh
openssl rand -base64 24 | tr -d '/+=' | head -c 24
```

Use that for `POSTGRES_PASSWORD` and `EMAIL_REGISTRY_DB_PASSWORD`. Strip `/+=` so docker-compose env interpolation stays boring.

External values:

| Env var | How to obtain |
| --- | --- |
| `L1_RPC_URL` | Alchemy/Infura Sepolia HTTPS endpoint. |
| `GOOGLE_CLIENT_ID` | Google OAuth web client ID for `https://email.dev.zk.money`. |
| `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_FROM` | Mailgun account/domain values for dev email sends. |

Fixed config:

| Env var | Value |
| --- | --- |
| `NETWORK` | `testnet` |
| `OBSIDION_SECRETS_SOURCE` | `aws` |
| `OBSIDION_TIER` | `dev` |
| `AWS_REGION` | `eu-west-2` |
| `ALLOWED_PAYLINK_DOMAINS` | `dev.zk.money,localhost` |
| `EMAIL_REGISTRY_URL` | `https://email.dev.zk.money/email` |
| `ADDRESS_REGISTRY_URL` | `https://addresses.dev.zk.money/addresses/latest.json` |

## Step 2 — Paste values into SSM

```sh
put() {
  local path="$1" key="$2" value="$3"
  aws ssm put-parameter \
    --region eu-west-2 \
    --name "${path}${key}" \
    --type SecureString \
    --value "$value" \
    --overwrite >/dev/null
  echo "ok ${path}${key}"
}

put /obsidion/dev/common/ ADMIN_SECRET_KEY '0x00...'
put /obsidion/dev/common/ L1_RPC_URL       'https://eth-sepolia.g.alchemy.com/v2/...'
put /obsidion/dev/common/ FPC_PASSWORD     '...'

put /obsidion/dev/compose/ NETWORK                    'testnet'
put /obsidion/dev/compose/ OBSIDION_SECRETS_SOURCE    'aws'
put /obsidion/dev/compose/ OBSIDION_TIER              'dev'
put /obsidion/dev/compose/ AWS_REGION                 'eu-west-2'
put /obsidion/dev/compose/ POSTGRES_PASSWORD          '...'
put /obsidion/dev/compose/ EMAIL_REGISTRY_DB_PASSWORD '...'
put /obsidion/dev/compose/ MAILGUN_API_KEY            '...'
put /obsidion/dev/compose/ MAILGUN_DOMAIN             'mg.dev.zk.money'
put /obsidion/dev/compose/ MAILGUN_FROM               'Obsidion Dev <postmaster@mg.dev.zk.money>'
put /obsidion/dev/compose/ ALLOWED_PAYLINK_DOMAINS    'dev.zk.money,localhost'
put /obsidion/dev/compose/ EMAIL_REGISTRY_URL         'https://email.dev.zk.money/email'
put /obsidion/dev/compose/ ADDRESS_REGISTRY_URL       'https://addresses.dev.zk.money/addresses/latest.json'

put /obsidion/dev/deploy/ L1_PRIVATE_KEY       '0x...'
put /obsidion/dev/deploy/ DEPLOYER_PRIVATE_KEY '0x...'
put /obsidion/dev/deploy/ GOOGLE_CLIENT_ID     '...apps.googleusercontent.com'
```

Verify nothing is still `REPLACE`:

```sh
aws ssm get-parameters-by-path \
  --region eu-west-2 \
  --path /obsidion/dev/ \
  --recursive --with-decryption \
  --query 'Parameters[?Value==`REPLACE`].Name' \
  --output text
```

## Step 3 — Apply Terraform

```sh
terraform apply
```

This creates the dev host, OIDC role, service CloudFront distributions, address-registry bucket/distribution, and log groups. Paste outputs into the `dev` GitHub Environment:

| Output | Lands in |
| --- | --- |
| `oidc_role_arn` | Secret `AWS_DEPLOY_ROLE_DEV` |
| `dev_instance_id` | Variable `DEV_INSTANCE_ID` |
| `address_registry_bucket_name` | Variable `OBSIDION_REGISTRY_BUCKET` |
| `address_registry_distribution_id` | Variable `OBSIDION_REGISTRY_DISTRIBUTION_ID` |

## Step 4 — Deploy contracts

Trigger `deploy-contracts-dev` from GitHub Actions:

- `version`: e.g. `0.1.0`
- `includes`: empty for all contracts
- `dry_run`: false
- `deploy_l1`: false on testnet. Use true only for sandbox-local stacks.
- `force`: false unless intentionally replacing existing addresses.

The workflow compiles Noir, builds the SDK and vendored oxide L1 artifacts, runs `packages/backend/scripts/deploy.ts`, uploads `addresses/<version>.json` plus `addresses/latest.json`, and invalidates the address-registry CloudFront pointer.

## Step 5 — Deploy backend

Trigger `deploy-backend-dev`. On first run it clones/fetches the repo on the dev host, materializes `.env.dev` from `/obsidion/dev/compose/`, fetches or builds Noir artifacts, builds compose images via `iac/backend-compose/Dockerfile.service`, runs `db:migrate` for `email-registry`, and starts the compose stack.

Final smoke:

```sh
ZONE=dev.zk.money
curl https://addresses.$ZONE/addresses/latest.json
curl https://email.$ZONE/health
curl https://paylink.$ZONE/
curl https://fees.$ZONE/fees/api/health
```

## Step 6 — Seed initial state

- Confirm Mailgun SPF/DKIM/MX records for `MAILGUN_DOMAIN` are live and Mailgun reports the domain as verified.
- Confirm `email-registry-jwk-cron` has pushed the current Google JWK set. Tail `/obsidion/dev/email-registry-jwk-cron` in CloudWatch if email paylink claims fail with "JWK not found."

## Rollback

Republish a prior address registry version as latest:

```sh
aws s3 cp \
  "s3://${OBSIDION_REGISTRY_BUCKET}/addresses/0.0.9.json" \
  "s3://${OBSIDION_REGISTRY_BUCKET}/addresses/latest.json"
aws cloudfront create-invalidation \
  --distribution-id "${OBSIDION_REGISTRY_DISTRIBUTION_ID}" \
  --paths "/addresses/latest.json"
```

If the host is wedged:

```sh
cd iac/envs/dev
terraform taint module.dev_host.aws_instance.this
terraform apply
```

The EBS data volume has `prevent_destroy = true` and reattaches; pgdata survives. Re-set `DEV_INSTANCE_ID` in the GH environment to the new instance ID, then re-trigger `deploy-backend-dev`.

## Logs

Every compose container ships stdout/stderr to CloudWatch Logs under `/obsidion/dev/<service>`. Use the AWS console or:

```sh
aws logs tail /obsidion/dev/email-registry --follow --region eu-west-2

for svc in postgres email-registry email-registry-jwk-cron paylink-storage fees; do
  aws logs tail "/obsidion/dev/$svc" --since 1h --region eu-west-2 \
    --format short 2>/dev/null | grep -iE "error|fatal" \
    | sed "s/^/[$svc] /"
done
```
