# Staging tier deploy runbook

Staging is **production-shape, on testnet** — ECS/Fargate, ALB, RDS, EventBridge,
SQS, KMS, Lambdas, all on `eu-west-2`. If staging works, prod works.

This runbook covers the steps **after** `deploy-backend-staging` has run
successfully — i.e. the per-service images are built and pushed to ECR, but the
rest of the stack isn't standing yet. For the bring-up that precedes this point
(Steps 0–4), see the recap below; the detailed work starts at **Step 5**.

> Region is `eu-west-2` everywhere **except** `deploy-contracts-staging`, which
> runs its OIDC session in `us-east-1` (see the gotcha in Step 6). KMS signing
> keys, RDS, ECS, SSM all live in `eu-west-2`.

> **Decommissioned services.** `ens-gateway`, `bridge-relayer`, `fees`, and the
> serverless `paylink` storage stack have been removed from the staging tier
> (Terraform, images, DNS, KMS keys, and their databases), and their bring-up
> steps have been pruned from this runbook: Step 7 (ENS resolver) is now a
> decommission stub. The live tier is `oidc-jwk-cron`, `address-registry`, and
> `account-service` (see "Adding account-service" below).

## Where you are (Steps 0–4, already done)

| Step | What it did | How |
| ---- | ----------- | --- |
| 0 | tfstate bucket + `staging.zk.money` hosted zone exist; `staging` GitHub Environment created (required reviewers; OIDC trust keys on `environment:staging`). | manual / `bootstrap-tfstate.sh` |
| 1 | OIDC role. `terraform output oidc_role_arn` → GH secret `AWS_DEPLOY_ROLE_STAGING`; registry bucket → GH var `OBSIDION_REGISTRY_BUCKET`. (Terraform creates no secret parameters — the seeder owns every value.) | `terraform apply -target=module.oidc` |
| 2 | Seeded every `/obsidion/staging/*` secret (fresh admin Fr key + L1 EOAs, per-tier strings; `OXIDE_ACCOUNT_{REGISTRY,FACTORY}` come from `sync-oxide-pins.sh`, not the seeder). Funded `L1_PRIVATE_KEY` (≥0.5 Sepolia ETH). | `iac/scripts/seed-secrets.sh staging` |
| 3 | Created the ECR repo without instantiating any ECS service that would try to pull from it. | `terraform apply -target=module.ecr` |
| 4 | Built + pushed the `oidc-jwk-cron` + `account-service` images as `<service>-<sha>` (ECR is **IMMUTABLE**). On a fresh tier the ECS-roll jobs skip with warnings because the services don't exist yet — that's still a green run. | `deploy-backend-staging` workflow |

**Note the `<sha>` from the Step 4 run summary** (the 8-char short commit) — you
need it in Step 5a. It's printed under "Built images (sha …)".

`DATABASE_URL` is still `REPLACE` at this point — that's expected.
`validate-secrets.sh` (the pre-roll gate inside `deploy-backend-staging`)
allow-lists it as "deferred"; it gets populated in Step 5b.

---

## Step 5 — Stand up the rest of the stack

This is the big one: full `terraform apply` creates the ECS services, RDS, ALB,
SQS, KMS keys, bastion, and the Lambdas (pointed at the stub for now). It has
ordered sub-steps because the DB-backed services have no `DATABASE_URL` until
RDS is bootstrapped.

### 5a — Pin image tags, then apply

The backend-tier module composes each image as `${ecr.url}:<service>-${var.<service>_image_tag}`,
so the value is the **bare SHA**, not `<service>-<sha>`. The variable default of
`"latest"` resolves to `:oidc-jwk-cron-latest` etc. — a tag that doesn't exist in
IMMUTABLE ECR — so it must be overridden.

Staging is the joint `iac/deployment` root run with `-var environment=staging`
(see its README for the invocation pattern; init once per shell/checkout):

```sh
cd iac/deployment
TF_DATA_DIR=.terraform-staging terraform init \
  -backend-config=bucket=obsidion-tfstate-staging \
  -backend-config=key=iac/envs/staging/app/terraform.tfstate

# <sha> = the Step-4 short SHA (no service prefix); a first bring-up of
# account-service also needs track=false — see "Adding account-service"
TF_DATA_DIR=.terraform-staging terraform apply -var environment=staging \
  -var 'oidc_jwk_cron_image_tag=<sha>' \
  -var 'account_service_image_tag=<sha>'
```

This brings up VPC, RDS, ECS cluster + services, ALB, SQS, and the bastion.

> **Services will crashloop here, and that's expected.** DB-backed services have
> no `DATABASE_URL` yet (5b) and the address registry isn't published until
> Step 6. Each ECS service has a `deployment_circuit_breaker`, so failed
> deployments auto-roll-back rather than wedge. You stabilize everything with the
> re-roll in 5c.

### 5b — Bootstrap per-service databases (writes `DATABASE_URL`)

RDS only exists after 5a. Run `rds-bootstrap.sh` from the bastion (the
`postgresql` provider isn't run through a tunnel — see `iac/scripts/README.md`).
It creates a database + LOGIN role per service and writes
`/obsidion/staging/<service>/DATABASE_URL` as a SecureString.

```sh
aws ssm start-session \
  --target $(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/deployment output -raw bastion_instance_id)

# inside the session:
export TIER=staging
export AWS_REGION=eu-west-2
export RDS_MASTER_SECRET_ARN=$(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/deployment output -raw rds_master_secret_arn)
export RDS_ENDPOINT=$(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/deployment output -raw rds_endpoint)
export RDS_PORT=5432
bash /tmp/rds-bootstrap.sh   # (curl the script onto the bastion first)
```

Covers `account-service` and `zkmoney-api` (the current `SERVICES` list).
Idempotent; passwords are generated only on first creation and never rotated by
re-runs.

### 5c — Re-roll the DB-dependent services

The services booted in 5a before their secrets existed. Force a fresh deployment
now that `DATABASE_URL` is written:

```sh
CLUSTER=obsidion-staging-cluster
aws ecs update-service --region eu-west-2 \
  --cluster "$CLUSTER" --service obsidion-staging-account-service \
  --force-new-deployment >/dev/null
aws ecs wait services-stable --region eu-west-2 \
  --cluster "$CLUSTER" --services obsidion-staging-account-service
```

---

## Step 6 — Deploy contracts (`deploy-contracts-staging`)

Trigger from the GitHub Actions UI (`workflow_dispatch`):

- `version`: registry slot override — leave empty to deploy the checkout's
  compiled-in `CONTRACT_SERVICE_VERSION` (**`0.0.3`** on v5), the slot clients
  read; any other value deploys fine and is then invisible to them (DESIGN.md
  §3.1). Not a release number. Re-run the same slot to add or replace a
  contract. There is no per-contract scoping: the run always walks the full
  contract graph, and the on-chain inventory decides what actually deploys.
- `dry_run`: false

The workflow installs Aztec + Foundry, compiles Noir, builds the SDK + vendored
oxide L1 artifacts, then runs `scripts/deployctl contracts deploy --target
staging [--slot <version>] [--dry-run]` — the same command a workstation runs.
That one call loads the deploy secrets from SSM (the
`/obsidion/staging/deploy/CLAIM_FPC_PASSWORD` param is required on every deploy —
the graph always includes ClaimFPC; the domain-owner pubkey is fetched from the
KMS key named by the `services/account-service/domain-owner-key-arn` fact),
restores the slot object and bridge-claim resume state from the registry bucket,
deploys, then uploads `addresses/<version>.json` + `addresses/latest.json` back
to it. The deployer pays L1 gas from
`/obsidion/staging/deploy/L1_PRIVATE_KEY` (funded in Step 2).

> **Region gotcha.** Unlike every other staging workflow, this one configures
> its OIDC session in `us-east-1` (`aws-region: us-east-1`), then reads SSM
> params and writes the S3 registry under that session. Confirm the staging SSM
> params and the `OBSIDION_REGISTRY_BUCKET` are reachable from `us-east-1`, or
> the `Fetch deploy parameters` step fails with an empty-parameter error. (If
> you hit this, it's a workflow-region mismatch, not a missing secret.)

> **Pin watching.** `AZTEC_VERSION` in the workflow YAML (`5.1.0`) must match the
> `@aztec/*` deps in `pnpm-lock.yaml`. Bumping requires a coordinated change
> across both.

Smoke-verify the registry published:

```sh
ZONE=staging.zk.money
curl -fsS https://addresses.$ZONE/addresses/latest.json          # {"version":"0.0.3"}
curl -fsS https://addresses.$ZONE/addresses/0.0.3.json | jq 'keys'
```

Once the registry is live, any registry-reading service goes healthy. Re-roll
one that is still crashlooping from Step 5a:

```sh
aws ecs update-service --region eu-west-2 \
  --cluster obsidion-staging-cluster --service obsidion-staging-account-service \
  --force-new-deployment >/dev/null
```

### Recovering from a partial contracts failure

Re-run the same slot. Idempotency is on-chain — addresses are deterministic in
(artifact, config, slot), so contracts that already deployed no-op and the run
picks up where it crashed. Bridge-claim resume state
(`packages/backend/address-registry/.deploy-state/<network>/state.json`,
gitignored) is round-tripped through the registry S3 bucket, so an interrupted
fee-juice bridge resumes instead of double-spending. No manual registry
reconstruction is needed.

---

## Step 7 — L1 ENS resolver (decommissioned)

The tag-resolution ENS resolver (`deploy-ens-staging` + the `ens-gateway`
CCIP-Read service) has been **decommissioned** — the wallet no longer resolves
tags through an L1 ENS resolver, and both the workflow and the service are gone
from this tier. **Skip this step.** Tag resolution now reads the oxide `Registry`
on-chain directly (see DESIGN.md).

---

## Step 8 — Final smoke + seed state

### Smoke every public endpoint

```sh
ZONE=staging.zk.money
for sub in account-service; do
  printf '%-26s' "$sub.$ZONE: "
  curl -fsS -o /dev/null -w '%{http_code}\n' "https://$sub.$ZONE/health" \
    || echo "(no /health — check the ECS service + CloudWatch)"
done
```

### Seed initial state

- **JWK rotation.** `oidc-jwk-cron` (EventBridge-scheduled one-shot task)
  pushes the current Google/Apple JWK sets into the OidcKeyRegistry contract
  hourly. The first fire publishes the initial set; if paylink claims fail
  with "JWK not found," check the cron task's CloudWatch logs
  (`output oidc_jwk_cron_log_group`).

---

## Adding account-service (a1 gasless onboarding)

`account-service` is the ERC-4337 onboarding operator: a domain `NameClaim`
signer + a Pimlico-hosted paymaster and bundler. Unlike Steps 5–8 this is an
**incremental add to an already-running tier**, so it has its own bring-up
sequence. It is **security-sensitive**, so several steps are operator-supplied.

> **Staging reuses the existing domainOwner key.** The one secp256k1 signer
> (domainOwner) is supplied as a **raw private key via SSM**
> (`ALLOW_RAW_KEYS=true`), matching the address the deployed Registry trusts —
> so the on-chain wiring is already in place; **AS-4 is verification, not
> setup.** (For a from-scratch tier,
> or to keep the key unextractable, import it into KMS with `kms-import-material.sh`
> + a `byok=true` key module and set `OXIDE_ACCOUNT_*_KMS_KEY_ARN` instead of the
> matching raw key — recommended for the non-rotatable domainOwner in prod.)

> **Expect a crash-loop from first launch until config is in place — that is the
> fail-closed design, not a defect.** The three startup preflights refuse to
> serve until every input is correct; the final re-roll (AS-8) turns it healthy.

**Operator inputs you need first:** the deployed Sepolia `Registry` and
`OxideAccountFactory` addresses + a paid Sepolia RPC URL, the domainOwner raw
private key, and the Pimlico API key + sponsorship-policy id (create the policy
in the Pimlico dashboard — it is the spend cap) — all seeded in AS-3.

### AS-1 — Build the image

Dispatch `deploy-backend-staging` with `services: account-service`; note the
8-char `<sha>` from the run summary. On a brand-new service the roll step skips
with a warning (no ECS service yet) — still a green run.

### AS-2 — Apply (creates the service + secret shells)

```sh
cd iac/deployment
TF_DATA_DIR=.terraform-staging terraform apply -var environment=staging \
  -var 'account_service_image_tag=<sha>' \
  -var 'account_service_track_deployed_image=false' \
  -var 'account_service_enabled_services=domain,paymaster,bundler'
# track=false: brand-new family, flip true in AS-8. Or enabled_services=domain
# for a phased first deploy.
```

The task starts crash-looping immediately (no config yet). Expected. No KMS keys
are created — the operator signers come in as raw secrets in AS-3.

### AS-3 — Seed the OXIDE_ACCOUNT_* secrets IMMEDIATELY (unblocks the whole tier)

The apply created `/obsidion/staging/account-service/*` `REPLACE` shells —
the L1-wiring values plus the Pimlico credentials. The domainOwner needs no
seeding: it signs from the tier's KMS key (the apply created it; wire-up is
Terraform's). **Until the shells are seeded, `validate-secrets.sh` fails the
`build-images` gate for _every_ staging deploy**, not just account-service —
so seed them in the same window. Read secret values from the staging key
store into the shell, never paste them inline or into a shared log.

> **`OXIDE_ACCOUNT_REGISTRY` and `OXIDE_ACCOUNT_FACTORY` are superseded on any tier with
> `enable_account_service_profile` on** — the service resolves those, the chain id and the ENS
> domain from its config profile and the oxide manifest that profile points at, and ignores the
> values below. They are still seeded during the bridge window so an image predating profile mode
> can boot, and a follow-up removes them. Mainnet still uses them — profile mode is refused there.
>
> **`OXIDE_ACCOUNT_L1_RPC_URL` keeps working and still wins.** A keyed endpoint is a credential and
> the profile is served publicly, so the document can only carry a public node — seed the paid
> endpoint here and profile mode will not displace it. Leave it unset only if the public node in the
> profile is genuinely what you want.

```sh
# addresses + RPC
for kv in \
  OXIDE_ACCOUNT_REGISTRY=0x... \
  OXIDE_ACCOUNT_FACTORY=0x... \
  OXIDE_ACCOUNT_L1_RPC_URL=https://sepolia.example/rpc ; do
  aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString \
    --name "/obsidion/staging/account-service/${kv%%=*}" --value "${kv#*=}"
done

# secret values — prompt for each so the value never lands in shell history
for name in OXIDE_ACCOUNT_PIMLICO_API_KEY \
            OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID ; do
  printf "%s: " "$name"; read -rs pk; echo  # printf+read -rs: zsh's read has no -p prompt flag
  aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString \
    --name "/obsidion/staging/account-service/$name" --value "$pk"
done
```

(`DATABASE_URL` stays `REPLACE` — the validator auto-defers it; it's written in AS-6.)

### AS-4 — Verify the domainOwner key + Pimlico credentials (read-only)

- **domainOwner** — is Registry-authorized to sign `NameClaim`: derive the KMS
  key's address (`node iac/scripts/kms-eoa-address.mjs "$(terraform -chdir=iac/deployment
  output -raw domain_owner_alias)"`) and confirm it is the address the Registry trusts.
- **Pimlico** — the API key resolves and the sponsorship policy is active:
  check the Pimlico dashboard (or a `pimlico_getUserOperationGasPrice` call
  against `https://api.pimlico.io/v2/11155111/rpc?apikey=<key>`), and confirm
  the policy's spend limits are sized to expected onboarding volume.

If the domainOwner is not authorized, do the Registry authorization from the
domain owner, then re-check.

### AS-5 — (removed)

There is nothing to fund: sponsorship gas is Pimlico's, capped by the
sponsorship policy.

### AS-6 — Bootstrap the account-service database (writes `DATABASE_URL`)

`rds-bootstrap.sh` now includes `account-service`. Run it from the bastion
exactly as in **Step 5c** — idempotent, so a re-run only adds the new DB + role
and writes `/obsidion/staging/account-service/DATABASE_URL`.

### AS-7 — Apply schema migrations

account-service does **not** auto-migrate on boot, and its `migrate.ts` reads
`DATABASE_URL` from `process.env` — populated on ECS only inside the running app
process (by the boot-time loader), never in an exec shell (and the runtime image
has no AWS CLI). So do **not** `aws ecs execute-command … pnpm db:migrate`.
Instead tunnel RDS to a local checkout and run the real `migrate.ts`:

```sh
# 1) forward RDS:5432 to localhost through the bastion (SSM; no repo on the bastion)
aws ssm start-session --region eu-west-2 \
  --target "$(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/deployment output -raw bastion_instance_id)" \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters "{\"host\":[\"$(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/deployment output -raw rds_endpoint)\"],\"portNumber\":[\"5432\"],\"localPortNumber\":[\"5432\"]}"

# 2) in another shell, from a local oxide-bump checkout — take the SSM DATABASE_URL,
#    rewrite the host to localhost:5432, and KEEP the ?sslmode=no-verify query:
DB=$(aws ssm get-parameter --region eu-west-2 --with-decryption \
  --name /obsidion/staging/account-service/DATABASE_URL --query Parameter.Value --output text)
DATABASE_URL="$(echo "$DB" | sed -E 's#@[^/]+/#@localhost:5432/#')" \
  pnpm --filter @obsidion/account-service db:migrate
```

The migrations are idempotent — DDL is `CREATE … IF NOT EXISTS`, and `008`'s data
purge is predicate-guarded so re-runs are no-ops; the service role has
`GRANT ALL ON SCHEMA public`, enough for both. Fallback: paste the
`packages/backend/account-service/src/db/migrations/*.sql` files as heredocs
into a bastion `psql` session.

For a release carrying a data migration (first: `008`, the plaintext-identity
purge), run the migrate step **before AND after** the AS-8 roll — the trailing
run purges rows the outgoing task generation wrote during the ECS overlap.
Correctness never depends on the ordering (new code cannot match pre-`008`
rows), so a missed run degrades retention timing, not behavior.

### AS-8 — Flip `track_deployed_image`, re-roll, smoke

```sh
# track is back to its default (true) — no override needed
cd iac/deployment && TF_DATA_DIR=.terraform-staging terraform apply -var environment=staging
aws ecs update-service --region eu-west-2 \
  --cluster obsidion-staging-cluster --service obsidion-staging-account-service \
  --force-new-deployment >/dev/null
aws ecs wait services-stable --region eu-west-2 \
  --cluster obsidion-staging-cluster --services obsidion-staging-account-service
curl -fsS -o /dev/null -w '%{http_code}\n' https://account.staging.zk.money/health
```

Do the re-roll in a **low-traffic window (or FREEZE first — below)**: a roll
briefly runs two tasks, and two bundler `NonceLock`s can collide on the shared
EOA (usually a retryable `nonce too low`, but `bundle()` can leave the paymaster
charged on an execution failure).

### AS-9 — Enable X sign-in (browser onboarding)

Only needed to serve the **web wallet**: browsers cannot do App Attest, so their
credential is an X-bound session instead. iOS keeps working on the same instance —
`app-attest` stays accepted alongside `x-session`.

Prerequisite: an X OAuth 2.0 app whose redirect URI is the wallet origin's
`/auth/x/callback` (`http://localhost:5173/auth/x/callback` for local dev). It
must match **byte-for-byte** or X refuses the code exchange.

Adding `xauth` to the tfvar is the whole switch — it also flips
`OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS` to `app-attest,x-session` and declares the
three `OXIDE_ACCOUNT_X_*` shells. Never set that env var by hand: `config.ts`
refuses to boot when the two disagree, which is exactly why it is derived.

```sh
# xauth is staging's default enabled_services branch — no override needed
cd iac/deployment && TF_DATA_DIR=.terraform-staging terraform apply -var environment=staging
```

Apply creates the three shells holding `REPLACE`, and
`validate-secrets.sh` gates **every** staging deploy on there being none
— so seed them in the same window, exactly as in AS-3:

```sh
put() { aws ssm put-parameter --region eu-west-2 --name "/obsidion/staging/account-service/$1" \
  --type SecureString --value "$2" --overwrite >/dev/null && echo "ok $1"; }

put OXIDE_ACCOUNT_X_CLIENT_ID    '<x app client id>'
# zsh has no `read -p` (there it means "from coprocess"); this works in both shells.
printf 'X client secret: ' >&2; read -rs V; echo
put OXIDE_ACCOUNT_X_CLIENT_SECRET "$V"; unset V
put OXIDE_ACCOUNT_X_REDIRECT_URI '<wallet origin>/auth/x/callback'

TIER=staging iac/scripts/validate-secrets.sh   # must print ✓ before re-rolling
```

Then re-roll per AS-8 and smoke the endpoint the wallet actually calls — it 404s
until `xauth` is mounted:

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' \
  -X POST https://account.staging.zk.money/xauth/start \
  -H 'content-type: application/json' -d '{}'
```

`/health` also echoes `enabledServices`, so it should now list `xauth`.

To back it out, drop `xauth` from the tfvar and apply — the shells stop being
declared and `ACCEPTED_CREDENTIALS` reverts to `app-attest`. Terraform leaves the
SSM parameters behind; delete them by hand.

### Startup preflights (all three must pass for `/health`)

The task fails closed on boot unless:

1. the L1 has the **EIP-7951 P-256 precompile** at `0x100` (Sepolia post-Osaka: yes);
2. the **bundler EOA is allowlisted** on the paymaster (AS-4);
3. `OxidePaymaster.signer` **equals** the paymaster-signer key's address (AS-4).

A `/health` 200 means all three passed. A crash-loop past AS-8 means one didn't
— check `/ecs/obsidion-staging-account-service`.

> **App-Attest posture (security).** The production App-Attest verifier is
> **implemented**, so the shipped default (no `IS_TEST_MODE`) authenticates real
> devices and is safe. **Do not set `ALLOW_TEST_MODE=true` while `paymaster` /
> `bundler` are enabled** — it disables the App-Attest gate, the IP rate limiter,
> and the per-device signup quota on a funded sponsor. A closed test window that
> truly needs it must add an edge gate first (a CloudFront-edge
> `X-Obsidion-Client` shared secret or a WAF IP allowlist). **Phased option:**
> deploy `account_service_enabled_services = "domain"` first (zero funds at risk)
> to prove real-device attestation end-to-end, then flip the tfvar to
> `"domain,paymaster,bundler"` and re-apply.

> **FREEZE incident switch.** On a suspected key compromise the fast first
> response is `FREEZE` — every mutating handler 503s while `/health` + info stay
> live. It's an ad-hoc SSM param (deliberately not in the Terraform bundle, so it
> never trips `validate-secrets.sh`):
>
> ```sh
> aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString \
>   --name /obsidion/staging/account-service/FREEZE --value true
> aws ecs update-service --region eu-west-2 \
>   --cluster obsidion-staging-cluster --service obsidion-staging-account-service \
>   --force-new-deployment >/dev/null
> ```
>
> The **domainOwner key is non-rotatable**: a leak can mint arbitrary
> `NameClaim`s and cannot be rotated without redeploying the `Registry` and
> migrating every claimed name. `FREEZE` is the only fast stop. Staging holds it
> as a raw SSM secret (SecureString, IAM-scoped) to reuse the existing key; for
> prod, move it into KMS (`byok=true`) so it is unextractable, and treat it as a
> root key.

---

## Adding zkmoney-api (analytics ingest)

Same incremental-add shape as account-service. `rds-bootstrap.sh` writes
`DATABASE_URL`; the one operator-seeded secret is `ANALYTICS_PEPPER` (the
paylink-analytics join-key pepper). Steps mirror AS-1 → AS-8:

1. **Build the image** — dispatch `deploy-backend-staging` with
   `services: zkmoney-api`; the roll step skips green (no service yet). Note the
   8-char `<sha>`.
2. **Apply** — `-var 'zkmoney_api_image_tag=<sha>'`
   `-var 'zkmoney_api_track_deployed_image=false'` on the staging apply (5a
   pattern). The task crash-loops until the DB exists — expected.
3. **Bootstrap the DB** — re-run `rds-bootstrap.sh` from the bastion (Step 5b);
   idempotent, adds the `zkmoney_api` DB + role and writes
   `/obsidion/staging/zkmoney-api/DATABASE_URL`. It also creates the
   `zkmoney_reporting` group role that migration 004 grants the funnel views to
   — the per-service LOGIN role has no `CREATEROLE`, so the migration cannot
   create it itself.
3b. **Seed the pepper** — the apply creates
   `/obsidion/staging/zkmoney-api/ANALYTICS_PEPPER` as a `REPLACE` shell, and
   `validate-secrets.sh` blocks every deploy until it is set (the
   service also refuses to boot on a missing, sentinel, or under-32-char value).
   Seed it before rolling an image that carries `/paylink-events`:

   ```sh
   aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString \
     --name /obsidion/staging/zkmoney-api/ANALYTICS_PEPPER \
     --value "$(openssl rand -hex 32)"
   aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString \
     --name /obsidion/staging/zkmoney-api/ANALYTICS_PEPPER_VERSION \
     --value 1
   ```

   Both parameters are created as `REPLACE` shells and the validate gate
   rejects every remaining sentinel, so seeding only the pepper still blocks
   all deploys — always seed the version with it.

   Do NOT rotate casually: a rotation orphans every in-flight created↔claimed
   join for a full 30-day claim window (DESIGN.md §2.3). When you do rotate,
   bump `ANALYTICS_PEPPER_VERSION` alongside it so history stays partitioned.
4. **Migrate** — as in AS-7, but with the zkmoney-api parameter and package:
   tunnel RDS through the bastion, rewrite the SSM `DATABASE_URL` host to
   `localhost:5432`, and run `pnpm --filter @obsidion/zkmoney-api db:migrate`. The
   migrations are idempotent `CREATE … IF NOT EXISTS`. Run this before the
   wallet starts emitting (step 6) — until the tables exist, events are dropped
   by the client's fire-and-forget transport rather than queued.

   To give an analyst read access to the funnel, create a login role and join it
   to the group — never hand out the service's own `DATABASE_URL` credential,
   which can read the raw table:

   ```sql
   CREATE ROLE zkm_analyst LOGIN PASSWORD '<generated>';
   GRANT CONNECT ON DATABASE zkmoney_api TO zkm_analyst;
   GRANT zkmoney_reporting TO zkm_analyst;
   ```
5. **Re-roll + flip** — re-dispatch with `services: zkmoney-api`, then set
   `zkmoney_api_track_deployed_image = true` and apply. Smoke:
   `curl https://zkmoney.staging.zk.money/health` (DB-backed — a 200 proves
   Postgres is reachable), then POST a test event through the edge and confirm
   the stored `user_agent` is the client's, not "Amazon CloudFront".
6. **Point the wallet at it** — set the GitHub repo variable
   `WEB_WALLET_ZKMONEY_API_URL=https://zkmoney.staging.zk.money`; the next
   web-wallet deploy from `next` bakes it in. Unset, the wallet's analytics
   client is a silent no-op by design.

## Viewing logs

Every ECS service ships stdout/stderr to CloudWatch under `/ecs/obsidion-staging-<service>`.

```sh
aws logs tail /ecs/obsidion-staging-account-service --follow --region eu-west-2

# last 1h of errors across services
for svc in account-service; do
  aws logs tail "/ecs/obsidion-staging-$svc" --since 1h --region eu-west-2 \
    --format short 2>/dev/null | grep -iE "error|fatal" | sed "s/^/[$svc] /"
done
```

Worker/cron log groups are surfaced as Terraform outputs
(`oidc_jwk_cron_log_group`).

---

## Rollback

### Contracts deployed badly

Republish a prior version as latest (registry bucket is in the GH var
`OBSIDION_REGISTRY_BUCKET`; distribution id in `service_cloudfront_distribution_ids`
or the address-registry output):

```sh
aws s3 cp \
  "s3://${OBSIDION_REGISTRY_BUCKET}/addresses/0.8.0.json" \
  "s3://${OBSIDION_REGISTRY_BUCKET}/addresses/latest.json" \
  --content-type application/json --cache-control "public,max-age=60"
aws cloudfront create-invalidation \
  --distribution-id "<address-registry-distribution-id>" \
  --paths "/addresses/latest.json"
```

Then re-roll any service that caches the registry with
`--force-new-deployment`.

### A service deploy went bad

Each ECS service has a `deployment_circuit_breaker` that auto-rolls-back a
failed deployment to the prior task-definition revision. To roll back manually,
re-point the service at an earlier revision:

```sh
aws ecs update-service --region eu-west-2 \
  --cluster obsidion-staging-cluster --service obsidion-staging-<svc> \
  --task-definition obsidion-staging-<svc>:<previous-revision>
```

### Verify funded L1 EOAs (the SSM raw keys used by contract deploys)

```sh
for k in L1_PRIVATE_KEY DEPLOYER_PRIVATE_KEY; do
  pk=$(aws ssm get-parameter --region eu-west-2 --with-decryption \
        --name /obsidion/staging/deploy/$k \
        --query Parameter.Value --output text)
  printf '%-22s %s\n' "$k:" "$(cast wallet address --private-key "$pk")"
done
```

account-service's runtime L1 signer is the **domainOwner KMS key**, not these.

---

## domainOwner KMS cutover (one-time, existing tier)

A staging tier that predates the KMS switch signs with the raw
`OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY`. Cutting it over rotates the key —
new material, new Ethereum address — so it's a short ceremony, in this order:

1. **Apply.** Creates the staging KMS key and re-tasks account-service with
   `OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN` (and without `ALLOW_RAW_KEYS`).
2. **Delete the raw param in the same window** — the service loads its whole
   SSM path into env at boot, and config.ts refuses a boot with both a private
   key and a KMS ARN set, so it crashloops until the param is gone:
   `aws ssm delete-parameter --region eu-west-2 --name /obsidion/staging/account-service/OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY`
   (and remove it from its GitHub-Environments source so a secrets sync
   doesn't resurrect it).
3. **Registry-authorize the new address** (AS-4's derive + authorize) — until
   then every NameClaim the new key signs is rejected on-chain.
4. **Re-bind ClaimFPC.** The deployed ClaimFPC pins the OLD pubkey immutably.
   Bump `CLAIM_FPC_PASSWORD` (or `CLAIM_FPC_SALT`) and re-run the contracts
   deploy: the config-drift gate throws on the in-place instance by design,
   and the bump is what moves the address so a fresh instance deploys bound
   to the KMS pubkey.

## What you do not need to do

- **No host SSH, no `docker compose`.** Staging is ECS/Fargate; the only "box"
  is the bastion, reached via SSM Session Manager solely for `rds-bootstrap.sh`
  and ad-hoc `psql`.
- **No re-tagging `latest` in ECR** — the repo is IMMUTABLE; every deploy pushes
  a new `<service>-<sha>` tag and pins it via `-var '<service>_image_tag=<sha>'`.
- **No key material handling for account-service.** Its one operator signer
  (domainOwner) is an AWS-managed KMS key — created by the apply, no import
  ceremony, no raw key to seed. Sponsorship gas is Pimlico's — nothing
  on-chain to fund.

## Turning on account-service profile mode

Reconcile **before** flipping anything. The oxide manifest's `shared` block has rolled at least once
since the three SSM addresses were last set by hand, so their freshness is unknown:

1. Read the live values:
   `aws ssm get-parameter --region eu-west-2 --with-decryption --name /obsidion/staging/account-service/OXIDE_ACCOUNT_REGISTRY`
   (and `…/OXIDE_ACCOUNT_FACTORY`).
2. Read the manifest the wallet uses — the `oxide.manifestUrl` of the profile version its `current`
   names — and take `shared.accountRegistry` and `shared.accountFactory`.
3. If they differ, staging onboarding is **already** broken or about to be, independently of this
   change. Record that now, so profile mode is not blamed for an outage it fixes.

Then:

1. iac applies on merge. Harmless — old and new variables are both present.
2. Confirm the staging profile is published and the oxide pointer of the version its `current` names
   resolves to the manifest the mobile client uses.
3. Roll the account-service image.
4. Check the boot event against **both** sources, which are not interchangeable:
   - against the fetched profile: `profileId`, `versionId`, `network`
   - `l1Rpc` is logged as host + digest, never the URL — the endpoint is a keyed credential. Check the
     host is the paid provider, and compare the digest across deployments to spot a silent change
   - against the selected manifest: `registry`, `factory`, `ensDomain`, `manifestGitSha`
   - `chainId` against both — that cross-source check is the one worth re-reading by hand

   ```sh
   aws logs tail /ecs/obsidion-staging-account-service --since 10m --region eu-west-2 \
     --filter-pattern '"account-service.config.resolved"'
   ```
5. Exercise **both** dependent surfaces. `config.registry` feeds the op allowlist *and* the EIP-712
   `verifyingContract`, so sponsorship passing does not prove signing does:
   - one real `userSignup` through `/paymaster/sponsor`
   - one `/domain/sign` NameClaim accepted on-chain
6. Follow-up PR drops the profile-owned identity variables — `OXIDE_ACCOUNT_{CHAIN_ID,REGISTRY,FACTORY,ENS_DOMAIN}`
   — from the task definition and from `seed-prod-secrets.sh` / `secrets-expected` / `validate-secrets.sh`.
   **`OXIDE_ACCOUNT_L1_RPC_URL` stays.** It is the one value the env deliberately wins on: the profile
   is served publicly so its `l1RpcUrl` can only be a public node, and removing the secret would move
   a funded operator onto that shared node on the next boot.

Rolling before publishing is a crash loop by design — the boot is fatal on a missing or mismatched
document. The bridge removes every silent failure mode and leaves the loud one.
