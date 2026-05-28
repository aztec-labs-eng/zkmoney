# Dev tier deploy runbook

From an empty AWS account to a working dev tier — no reused keys, no existing contracts.

## Prerequisites

- AWS account, `aws` CLI configured for `eu-west-2`.
- `foundry` installed (`cast`, `forge`) — used to mint and fund L1 keys.
- `openssl` — used to mint Aztec field-element keys.
- `jq`, `pnpm` 9.14.4, Node ≥ 22.
- Dev hosted zone `dev.zk.money` exists in the dev account with NS delegation
  from the parent zone (see `iac/envs/dev/README.md` Phase 0).
- TF remote-state bucket `obsidion-tfstate-dev` exists in `eu-west-2`.
- New workflow files land on `alpha` (the default branch) so `workflow_dispatch` surfaces them.

## Step 0 — Create the SSM parameter shells

```sh
cd iac/envs/dev
terraform init
terraform apply -target=module.secrets
```

Creates one SecureString per env-var under `/obsidion/dev/<service>/<KEY>`,
each populated with the literal string `REPLACE`. `lifecycle.ignore_changes`
keeps Terraform from clobbering values once you paste them in.

## Step 1 — Mint every secret

### Aztec field-element keys

`ADMIN_SECRET_KEY` parses via `Fr.fromString` (BN254 Fr) and throws on values ≥ the modulus
rather than reducing — a naive `openssl rand -hex 32` fails ~80% of the time. Force a leading
`0x00` byte:

| Env var            | Mint command                                  |
| ------------------ | --------------------------------------------- |
| `ADMIN_SECRET_KEY` | `printf '0x00%s\n' "$(openssl rand -hex 31)"` |

`DEPLOYER_PRIVATE_KEY` is used by `deploy-ens-dev` as a secp256k1 EOA key,
not parsed as an Aztec field element. Mint with `cast wallet new --json`
and fund it (≥0.01 Sepolia ETH for ENS rent + resolver deploy).

### L1 secp256k1 EOA keys

| Env var                      | How to mint              | After                                                                                   |
| ---------------------------- | ------------------------ | --------------------------------------------------------------------------------------- |
| `L1_PRIVATE_KEY`             | `cast wallet new --json` | Fund the derived address with ≥0.5 Sepolia ETH                                          |
| `RELAYER_PRIVATE_KEY`        | `cast wallet new --json` | Fund the derived address with ≥0.2 Sepolia ETH                                          |
| `GATEWAY_SIGNER_PRIVATE_KEY` | `cast wallet new --json` | No L1 funding — only the address gets registered into the L1 OffchainResolver at Step 5 |

Sepolia faucets are slow. Fund the EOAs early.

### Random passwords (one-liner each)

```sh
openssl rand -base64 24 | tr -d '/+=' | head -c 24
```

Used for `POSTGRES_PASSWORD`, `EMAIL_REGISTRY_DB_PASSWORD`,
`ENS_GATEWAY_DB_PASSWORD`, `BRIDGE_RELAYER_DB_PASSWORD`. Strip `/+=` so
the value survives docker-compose env interpolation without escaping.

### External-account values

| Env var            | How to obtain                                                                                                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `L1_RPC_URL`       | [Alchemy](https://dashboard.alchemy.com) → Create App → Ethereum Sepolia → copy HTTPS endpoint. **Must be a real paid endpoint** — `@obsidion/core`'s `L1_RPC_URL.SEPOLIA` fallback points at BlastAPI, which has been retired and returns 403.          |
| `GOOGLE_CLIENT_ID` | Google Cloud Console → APIs & Services → Credentials → Create OAuth 2.0 Client ID → Application type: **Web application** → Authorized JavaScript origins: `https://email.dev.zk.money` → copy the Client ID (it's public; the secret stays in Google). |
| `MAILGUN_API_KEY`  | [Mailgun](https://app.mailgun.com) → API Keys → Add new key.                                                                                                                                                                                            |
| `MAILGUN_DOMAIN`   | Mailgun → Sending → Domains → Add `mg.dev.zk.money` → publish SPF/DKIM/MX records into Route 53. Use this exact domain string.                                                                                                                          |
| `MAILGUN_FROM`     | `Obsidion Dev <postmaster@mg.dev.zk.money>` (or whatever you verified).                                                                                                                                                                                 |

### Fixed-config values

| Env var                   | Value                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| `NETWORK`                 | `testnet`                                                                                      |
| `OBSIDION_SECRETS_SOURCE` | `aws`                                                                                          |
| `OBSIDION_TIER`           | `dev`                                                                                          |
| `AWS_REGION`              | `eu-west-2`                                                                                    |
| `ALLOWED_PAYLINK_DOMAINS` | `dev.zk.money,localhost`                                                                       |
| `EMAIL_REGISTRY_URL`      | `https://email.dev.zk.money/email`                                                             |
| `ADDRESS_REGISTRY_URL`    | `https://addresses.dev.zk.money/addresses/latest.json`                                         |
| `AZTEC_NODE_URL`          | The Aztec testnet node URL the tier targets (publish via Aztec docs / op channel).             |

## Step 2 — Paste every value into SSM

```sh
put() {
  local path="$1" key="$2" value="$3"
  aws ssm put-parameter \
    --region eu-west-2 \
    --name "${path}${key}" \
    --type SecureString \
    --value "$value" \
    --overwrite >/dev/null
  echo "✓ ${path}${key}"
}

# /common/
put /obsidion/dev/common/ ADMIN_SECRET_KEY '0x00...'
put /obsidion/dev/common/ L1_RPC_URL       'https://eth-sepolia.g.alchemy.com/v2/...'

# /compose/
put /obsidion/dev/compose/ NETWORK                      'testnet'
put /obsidion/dev/compose/ OBSIDION_SECRETS_SOURCE      'aws'
put /obsidion/dev/compose/ OBSIDION_TIER                'dev'
put /obsidion/dev/compose/ AWS_REGION                   'eu-west-2'
put /obsidion/dev/compose/ POSTGRES_PASSWORD            '...'
put /obsidion/dev/compose/ EMAIL_REGISTRY_DB_PASSWORD   '...'
put /obsidion/dev/compose/ ENS_GATEWAY_DB_PASSWORD      '...'
put /obsidion/dev/compose/ BRIDGE_RELAYER_DB_PASSWORD   '...'
put /obsidion/dev/compose/ MAILGUN_API_KEY              '...'
put /obsidion/dev/compose/ MAILGUN_DOMAIN               'mg.dev.zk.money'
put /obsidion/dev/compose/ MAILGUN_FROM                 'Obsidion Dev <postmaster@mg.dev.zk.money>'
put /obsidion/dev/compose/ ALLOWED_PAYLINK_DOMAINS      'dev.zk.money,localhost'
put /obsidion/dev/compose/ EMAIL_REGISTRY_URL           'https://email.dev.zk.money/email'
put /obsidion/dev/compose/ ADDRESS_REGISTRY_URL         'https://addresses.dev.zk.money/addresses/latest.json'

# /deploy/
put /obsidion/dev/deploy/ L1_PRIVATE_KEY       '0x...'
put /obsidion/dev/deploy/ DEPLOYER_PRIVATE_KEY '0x...'
put /obsidion/dev/deploy/ GOOGLE_CLIENT_ID     '...apps.googleusercontent.com'

# /bridge-relayer/
put /obsidion/dev/bridge-relayer/ RELAYER_PRIVATE_KEY '0x...'
put /obsidion/dev/bridge-relayer/ AZTEC_NODE_URL      'https://...'

# /fees/ — empty after alpha's FPC refactor (commit 0eb2285e2) collapsed
# ObsidionFPC + App Attest into the sponsor-zk on-chain flow.

# /ens-gateway/
put /obsidion/dev/ens-gateway/ GATEWAY_SIGNER_PRIVATE_KEY '0x...'
put /obsidion/dev/ens-gateway/ ROLLUP_ID                  '<rollup-id-string>'
put /obsidion/dev/ens-gateway/ APP_ATTEST_ENABLED         'true'
```

Verify nothing is still `REPLACE`:

```sh
aws ssm get-parameters-by-path \
  --region eu-west-2 \
  --path /obsidion/dev/ \
  --recursive --with-decryption \
  --query 'Parameters[?Value==`REPLACE`].Name' \
  --output text
# (empty output = all populated)
```

## Step 3 — Apply the rest of Terraform

```sh
terraform apply
```

Creates: dev host (EC2 + EBS + EIP, Ubuntu 24.04 base), OIDC role, edge
CloudFront + ACM + Route 53 records, address-registry bucket + CloudFront.

Paste the four outputs into the `dev` GitHub Environment:

| Output                              | Lands in                                |
| ----------------------------------- | --------------------------------------- |
| `oidc_role_arn`                     | Secret `AWS_DEPLOY_ROLE_DEV`            |
| `dev_instance_id`                   | Variable `DEV_INSTANCE_ID`              |
| `address_registry_bucket_name`      | Variable `OBSIDION_REGISTRY_BUCKET`     |
| `address_registry_distribution_id`  | Variable `OBSIDION_REGISTRY_DISTRIBUTION_ID` |

Create the `dev` GitHub Environment if it doesn't exist (Settings →
Environments → New) — OIDC trust at `iac/envs/dev/main.tf` keys on
`environment:dev`.

**AMI bumps.** The dev-host `aws_instance` has `lifecycle.ignore_changes = [ami]`, so AMI filter
changes silently no-op. Force replacement with `terraform taint module.dev_host.aws_instance.this`,
then re-set `DEV_INSTANCE_ID` in the GH environment.

## Step 4 — Deploy Aztec + L1 bridge contracts (`deploy-contracts-dev`)

Trigger the workflow from GitHub Actions UI (`workflow_dispatch`):

- `version`: e.g. `0.1.0` (or whatever semantic version you're starting at)
- `includes`: empty (deploys all)
- `dry_run`: false
- **`deploy_l1`: true** — required on the first deploy of a fresh tier
  so the L1 bridge contracts (`MockERC20`, `ObsidionTokenPortal`,
  `StealthDepositFactory`) get deployed. Leave **off** for every
  subsequent run; the workflow's S3-hydration step picks up the existing
  L1 addresses from the published registry.
- `force`: false — only flip to true if you want to bypass per-contract
  idempotency and redeploy everything.

The workflow:

1. Hydrates the deploy checkpoint from S3. Reads `addresses/latest.json`,
   fetches the referenced per-version object, overwrites the local
   `packages/backend/address-registry/deployed-contracts.json`. Fresh
   tier (S3 empty) → initializes with `{}`.
2. Fetches the seven `/deploy/`, `/common/`, `/compose/`, `/fees/`
   secrets from SSM.
3. Installs Aztec + Foundry on the runner, compiles Noir contracts,
   builds the workspace SDK + l1-bridge forge artifacts.
4. Runs `pnpm exec tsx scripts/deploy.ts --network testnet --version
   <inputs.version> --tokens USDC` (plus `--deployL1` / `--force` if
   set).
5. Uploads `addresses/<version>.json` and `addresses/latest.json` to S3.
6. Invalidates `/addresses/latest.json` at CloudFront.

What gets deployed (when `deploy_l1=true` and registry is empty):

- L1 `MockERC20`, `ObsidionTokenPortal`, `StealthDepositFactory` from
  `L1_PRIVATE_KEY`.
- L1 `initializePortal` call wiring the portal to the new L2 bridge.
- L2 `SchnorrAccount` admin at `ADMIN_SECRET_KEY` (self-funded via
  bridged fee juice).
- L2 USDC, Bridge, EmailRegistry, ObsidionFPC, SponsorFPC, paylink
  email + direct.
- `GOOGLE_CLIENT_ID` written into EmailRegistry via
  `batchAddAudsAndJWKs`.

**Pin watching:** the `AZTEC_VERSION` env in the workflow YAML must
match the `@aztec/*` deps in `pnpm-lock.yaml`. The same pin is
referenced from `iac/modules/dev-host/cloud-init.yml` (host install)
and `ci-sandbox.yml` (CI compile). When bumping the Aztec SDK, update
all three in lockstep.

### Recovering from a partial failure

If `deploy.ts` crashes after some contracts deployed but before `process.exit(0)`, the registry
is never published — a naive re-run redeploys everything. Reconstruct `deployed-contracts.json`
from the prior run's `✅ … deployed at: 0x…` log lines, upload as `addresses/0.x.y.json` +
`addresses/latest.json`, then re-run. The script's idempotency picks up existing contracts via
the registry. (The admin account is the only one detected independently, via init-nullifier.)

## Step 5 — Deploy L1 ENS resolver (`deploy-ens-dev`)

**One-shot per tier, zero inputs.** Trigger only on the very first dev
deploy. Subsequent contract deploys must leave ENS state alone —
re-running this workflow after `zkmon-dev.eth` is registered tries to
re-register and reverts.

Order matters: `deploy-ens-dev` calls `ContractService.getL1Addresses()`,
so the L1 `ObsidionTokenPortal` must already be in the address registry
— i.e. `deploy-contracts-dev` (Step 4) must have completed first.

The workflow:

1. Fetches `/common/L1_RPC_URL`, `/deploy/DEPLOYER_PRIVATE_KEY`,
   `/ens-gateway/GATEWAY_SIGNER_PRIVATE_KEY`, `/compose/ADDRESS_REGISTRY_URL`
   from SSM.
2. Runs `packages/backend/ens-gateway/scripts/deploy-sepolia.ts`:
   - Loads L1 addresses from the registry (via CloudFront).
   - Deploys `ObsidionStealthResolver` constructed with
     `(GATEWAY_SIGNER_PRIVATE_KEY.address, [GATEWAY_URL], 300)`.
   - Registers `zkmon-dev.eth` via ENS commit-reveal. Phase 2 polls
     `latest` block timestamp until it crosses
     `commit_ts + minCommitmentAge` — wall-clock sleeping alone races
     against Sepolia block production and reverts `CommitmentTooNew`.
   - Creates `kz.zkmon-dev.eth` and `setResolver` to the new resolver.
3. Uploads `sepolia-ens-deployment.json` as a workflow artifact.
4. Publishes the resolver address to SSM at
   `/obsidion/dev/ens-gateway/RESOLVER_ADDRESS`. The gateway reads this
   at container start via `loadSecretsIntoEnv("ens-gateway")` and uses
   it as the signature domain. The Terraform-managed shell starts as
   `"REPLACE"` — anything other than a 0x-prefixed 42-char hex string
   is treated as unset by `pickResolverAddress()`.

After this completes, **trigger `deploy-backend-dev`** (or
`docker compose restart ens-gateway` on the host) so the gateway picks
up the freshly-written `RESOLVER_ADDRESS`.

### Chain of trust (for reference)

A wallet lookup of `alice.kz.zkmon-dev.eth`:

1. Wallet asks the canonical L1 ENS registry for the resolver bound to
   `kz.zkmon-dev.eth`.
2. Registry returns the OffchainResolver address from this Step.
3. Wallet calls `resolve(...)`; resolver reverts with
   `OffchainLookup(gateway_url, ...)` per EIP-3668.
4. Wallet substitutes `{sender}` and `{data}` in the URL and fetches
   `https://ens.dev.zk.money/ccip/0x.../0x...`.
5. Gateway returns a response signed by `GATEWAY_SIGNER_PRIVATE_KEY`.
6. Wallet verifies the signature against the signer address baked into
   the resolver at deploy time.

Smoke-verify the registry is published:

```sh
curl -fsS https://addresses.dev.zk.money/addresses/latest.json
# {"version":"0.1.0"}
curl -fsS https://addresses.dev.zk.money/addresses/0.1.0.json | jq 'keys'
```

## Step 6 — Boot the backend (`deploy-backend-dev`)

Trigger from GitHub Actions UI. `ref` defaults to `alpha`.

On first run the workflow:

1. Clones the repo on the host using the per-run `GITHUB_TOKEN` (URL
   embedded, never persisted to `.git/config`).
2. Installs AWS CLI v2, Node 24, pnpm, yarn, build-essential, and Aztec
   (all idempotent — pre-installed on hosts whose cloud-init has run).
3. Materializes `.env.dev` from `/obsidion/dev/compose/`.
4. `pnpm install --frozen-lockfile`, compiles Noir contracts via
   `scripts/build_contracts.sh`, builds `@obsidion/sdk` via tsc.
5. Runs `db:migrate` for ens-gateway / email-registry.
6. `compose up -d --remove-orphans`.

Final smoke:

```sh
ZONE=dev.zk.money
for sub in email paylink ens fees; do
  printf '%-22s' "$sub.$ZONE: "
  curl -fsS -o /dev/null -w '%{http_code}\n' "https://$sub.$ZONE/health" \
    || echo "(no /health on this service — check manually)"
done
```

`ens-gateway`'s health check is wired into the workflow's last step, so
a green workflow already proves that one.

## Step 7 — Seed initial state

- **Mailgun DNS records.** Confirm SPF/DKIM/MX records for `MAILGUN_DOMAIN`
  are live in Route 53 (`dig TXT mg.dev.zk.money +short`) and that
  Mailgun reports the domain as **verified**. Until then email delivery
  silently fails.
- **JWK rotation cron.** `email-registry-jwk-cron` reads
  `ADMIN_SECRET_KEY` and pushes the current Google JWK set into the
  EmailRegistry contract on a schedule. First run publishes the initial
  set; tail `docker compose logs email-registry-jwk-cron` if paylink
  claims fail with "JWK not found."

## What you do not need to do

- No manual `docker compose up` on the host — `deploy-backend-dev` is
  the only entry point. SSH is closed; SSM SendCommand is the door.
- No `git config` on the host — the per-run token is the only credential.
- No `pgdata` mount setup — `dev-host` provisions a persistent EBS
  volume at `/mnt/data` and compose maps Postgres there.
- No image registry — dev builds on the host. (Staging uses ECR + ECS.)

## Rollback

### Contracts deployed badly

Republish a prior version as latest:

```sh
aws s3 cp \
  "s3://${OBSIDION_REGISTRY_BUCKET}/addresses/0.0.9.json" \
  "s3://${OBSIDION_REGISTRY_BUCKET}/addresses/latest.json"
aws cloudfront create-invalidation \
  --distribution-id "${OBSIDION_REGISTRY_DISTRIBUTION_ID}" \
  --paths "/addresses/latest.json"
```

### Host is wedged

```sh
cd iac/envs/dev
terraform taint module.dev_host.aws_instance.this
terraform apply
```

EBS data volume has `prevent_destroy = true` and reattaches; pgdata
survives. Re-set `DEV_INSTANCE_ID` in the GH environment to the new
instance ID. Re-trigger `deploy-backend-dev`.

### Verify the funded L1 EOAs

```sh
for k in L1_PRIVATE_KEY DEPLOYER_PRIVATE_KEY; do
  pk=$(aws ssm get-parameter --region eu-west-2 --with-decryption \
        --name /obsidion/dev/deploy/$k \
        --query Parameter.Value --output text)
  printf '%-22s %s\n' "$k:" "$(cast wallet address --private-key "$pk")"
done

pk=$(aws ssm get-parameter --region eu-west-2 --with-decryption \
      --name /obsidion/dev/bridge-relayer/RELAYER_PRIVATE_KEY \
      --query Parameter.Value --output text)
printf '%-22s %s\n' "RELAYER_PRIVATE_KEY:" \
  "$(cast wallet address --private-key "$pk")"
```

## Viewing logs without SSH'ing into the box

Every compose container ships its stdout/stderr to CloudWatch Logs under
`/obsidion/dev/<service>`. Team members read via the AWS console or the CLI
with the read-only `CloudWatch Logs` IAM permission — no SSM session
needed.

Console:
- CloudWatch → Logs → Log groups → `/obsidion/dev/<service>`
- For cross-service search use **Logs Insights**:
  ```
  fields @timestamp, @log, @message
  | filter @message like /ERROR/
  | sort @timestamp desc
  | limit 100
  ```

CLI (live tail, equivalent to `docker compose logs -f` from the box):

```sh
aws logs tail /obsidion/dev/bridge-relayer --follow --region eu-west-2

# Last 1h of errors across every service in one stream
for svc in postgres email-registry email-registry-jwk-cron ens-gateway \
           paylink-storage fees bridge-relayer; do
  aws logs tail "/obsidion/dev/$svc" --since 1h --region eu-west-2 \
    --format short 2>/dev/null | grep -iE "error|fatal" \
    | sed "s/^/[$svc] /"
done
```

The `awslogs` driver replaces `docker compose logs` on the dev host — the
docker CLI can't read CloudWatch streams. Use `aws logs tail` instead.
Local-dev developers running `docker compose up` (without the
`docker-compose.cloudwatch.yml` overlay) keep the default `json-file`
driver and `docker compose logs` works as normal.

Retention is 30 days per group, set in `iac/envs/dev/main.tf`
(`aws_cloudwatch_log_group.compose`). Tune per service if any are noisy.
