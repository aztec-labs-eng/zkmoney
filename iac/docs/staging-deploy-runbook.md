# Staging tier deploy runbook

Staging is **production-shape, on testnet** — ECS/Fargate, ALB, RDS, EventBridge,
SQS, KMS, Lambdas, all on `eu-west-2`. If staging works, prod works.

This runbook covers the steps **after** `CD — Backend APIs` has run
successfully — i.e. the per-service images are built and pushed to ECR, but the
rest of the stack isn't standing yet. For the bring-up that precedes this point
(Steps 0–4), see the recap below; the detailed work starts at **Step 5**.

> Region is `eu-west-2` everywhere. KMS signing keys, RDS, ECS, SSM all live in
> `eu-west-2`.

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
| 1 | OIDC role. `terraform output oidc_role_arn` → GH secret `AWS_DEPLOY_ROLE_STAGING`. (Terraform creates no secret parameters — the seeder owns every value.) | `terraform apply -target=module.oidc` |
| 2 | Seeded every `/obsidion/staging/*` secret (fresh admin Fr key + L1 EOAs, per-tier strings). Funded `L1_PRIVATE_KEY` (≥0.5 Sepolia ETH). | `iac/scripts/seed-secrets.sh staging` |
| 3 | Created the ECR repo without instantiating any ECS service that would try to pull from it. | `terraform apply -target=module.ecr` |
| 4 | Built + pushed the `oidc-jwk-cron` + `account-service` images as `<service>-<sha>` (ECR is **IMMUTABLE**). On a fresh tier the ECS-roll jobs skip with warnings because the services don't exist yet — that's still a green run. | `CD — Backend APIs` workflow |

**Note the `<sha>` from the Step 4 run summary** (the 8-char short commit) — you
need it in Step 5a. It's printed under "Built images (sha …)".

`DATABASE_URL` is still `REPLACE` at this point — that's expected.
`validate-secrets.sh` (the pre-roll gate inside `CD — Backend APIs`)
allow-lists it as "deferred"; it gets populated in Step 5b.

---

## Step 5 — Stand up the rest of the stack

This is the big one: full `terraform apply` creates the ECS services, RDS, ALB,
SQS, KMS keys, bastion, and the Lambdas (pointed at the stub for now). It has
ordered sub-steps because the DB-backed services have no `DATABASE_URL` until
RDS is bootstrapped.

### 5a — Pin image tags, then apply

The app-tier module composes each image as `${ecr.url}:<service>-${var.<service>_image_tag}`,
so the value is the **bare SHA**, not `<service>-<sha>`. The variable default of
`"latest"` resolves to `:oidc-jwk-cron-latest` etc. — a tag that doesn't exist in
IMMUTABLE ECR — so it must be overridden.

Staging is the joint `iac/zkmoney-app` root run with `-var environment=staging`
(see its README for the invocation pattern; init once per shell/checkout):

```sh
cd iac/zkmoney-app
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
> no `DATABASE_URL` yet (5b) and the config profile isn't published until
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
  --target $(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/zkmoney-app output -raw bastion_instance_id)

# inside the session:
export TIER=staging
export AWS_REGION=eu-west-2
export RDS_MASTER_SECRET_ARN=$(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/zkmoney-app output -raw rds_master_secret_arn)
export RDS_ENDPOINT=$(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/zkmoney-app output -raw rds_endpoint)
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

## Step 6 — Deploy contracts (`Deploy zkMoney`)

Contracts deploy through the one-button lane: dispatch **Deploy zkMoney** with
`target: staging` (optionally `skip_infra`/`skip_backend` for a contracts-focused run), or run
`scripts/deployctl contracts deploy --target staging [--slot <version>] [--dry-run]` from a
workstation.

- `slot`: leave empty to deploy the checkout's compiled-in `CONTRACT_SERVICE_VERSION`
  (**`0.0.3`** on v5), the slot clients read; any other value deploys fine and is then invisible
  to them. Not a release number. Re-run the same slot to add or replace a
  contract. There is no per-contract scoping: the run always walks the full contract graph, and
  the on-chain inventory decides what actually deploys.

The deploy loads its secrets from SSM (the `/obsidion/staging/deploy/CLAIM_FPC_PASSWORD` param is
required on every deploy — the graph always includes ClaimFPC; the domain-owner pubkey is fetched
from the KMS key named by the `services/account-service/domain-owner-key-arn` fact), restores the
bridge-claim resume state from S3, deploys, and emits the manifest-slice envelope the profile
publish composes; `all deploy`'s finalize is the single store write. The deployer pays L1 gas
from `/obsidion/staging/deploy/L1_PRIVATE_KEY` (funded in Step 2).

> **Pin watching.** `AZTEC_VERSION` in the workflow YAML must match the `@aztec/*` deps in
> `pnpm-lock.yaml`. Bumping requires a coordinated change across both.

Smoke-verify the profile published:

```sh
ZONE=staging.zk.money
curl -fsS https://cdn.$ZONE/profiles/v5/current.json | jq '.current, .versions[.current].gitSha'
```

Once the profile is live, any profile-reading service goes healthy. Re-roll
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
(`packages/tooling/l2-contracts-deployer/.deploy-state/<network>/state.json` and
`passwordFpcBootstrap.json`, gitignored) is round-tripped through the tier's
private `obsidion-deploy-state-<env>` bucket (facts key `deploy/state-bucket`),
so an interrupted fee-juice bridge resumes instead of double-spending. A tier
whose state predates that bucket starts fresh — addresses re-derive
deterministically from the chain and an absent bootstrap file is an empty
claim store. Before the first deploy against the new bucket, confirm the old
registry copy (`s3://obsidion-address-registry-<tier>/deploy-state/`) holds no
in-flight claim: `pendingClaims` empty and no `passwordFpcBootstrap.json`. If
one exists, copy it to its exact new key — the deploy reads
`<network>/state.json`, and an `s3 cp` into the bare `<network>/` prefix keeps
the legacy `<network>.json` basename, landing at a key nothing reads — then
delete the registry original and invalidate `/deploy-state/*` on the
registry's CloudFront, since the registry serves every key publicly and a live
record carries the claim secret. The prod runbook's Phase 5 spells out the
exact commands.

---

## Step 7 — L1 ENS resolver (decommissioned)

The tag-resolution ENS resolver (`deploy-ens-staging` + the `ens-gateway`
CCIP-Read service) has been **decommissioned** — the wallet no longer resolves
tags through an L1 ENS resolver, and both the workflow and the service are gone
from this tier. **Skip this step.** Tag resolution now reads the oxide `Registry`
on-chain directly.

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

## Adding account-service (registration claim server)

`account-service` is the registration claim server: the domain `NameClaim`
signer plus the operator-signed `SignedTerms` that price each name. Unlike Steps 5–8 this is an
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
> fail-closed design, not a defect.** Boot refuses until the profile resolves and
> every required secret is seeded; the final re-roll (AS-8) turns it healthy.

**Operator inputs you need first:** a paid Sepolia RPC URL and the standard
registration schedule (tag fee + minimum deposit, fee-token base units) — seeded in
AS-3. The `Registry` and `RegistrationController` come from the profile's oxide
manifest; the domainOwner signs from the tier's KMS key.

### AS-1 — Build the image

Dispatch `CD — Backend APIs` with `services: account-service`; note the
8-char `<sha>` from the run summary. On a brand-new service the roll step skips
with a warning (no ECS service yet) — still a green run.

### AS-2 — Apply (creates the service + secret shells)

```sh
cd iac/zkmoney-app
TF_DATA_DIR=.terraform-staging terraform apply -var environment=staging \
  -var 'account_service_image_tag=<sha>' \
  -var 'account_service_track_deployed_image=false' \
# track=false: brand-new family, flip true in AS-8.
```

The task starts crash-looping immediately (no config yet). Expected. No KMS keys
are created — the operator signers come in as raw secrets in AS-3.

### AS-3 — Seed the OXIDE_ACCOUNT_* secrets IMMEDIATELY (unblocks the whole tier)

Seed `/obsidion/staging/account-service/*` —
the L1 RPC plus the standard registration schedule. The domainOwner needs no
seeding: it signs from the tier's KMS key (the apply created it; wire-up is
Terraform's). **Until the shells are seeded, `validate-secrets.sh` fails the
`build-images` gate for _every_ staging deploy**, not just account-service —
so seed them in the same window. Read secret values from the staging key
store into the shell, never paste them inline or into a shared log.

> **The Registry and RegistrationController are not SSM values** — the service resolves those and
> the chain id from its config profile and the oxide manifest that profile points at, on every
> tier. The pre-profile `OXIDE_ACCOUNT_{REGISTRY,FACTORY}` parameters are dead — nothing reads
> them; delete them (a one-off operator action).
>
> **A resolved controller makes the standard schedule mandatory.** `config.ts` refuses to boot
> with `ACCOUNT_REGISTRATION_{FEE,MIN}` unset once the manifest carries a `RegistrationController`
> — defaulting them would silently sign every registration free. Seed them below even while the
> staging manifest predates the controller; they are inert until it lands.
>
> **`OXIDE_ACCOUNT_L1_RPC_URL` keeps working and still wins.** A keyed endpoint is a credential and
> the profile is served publicly, so the document can only carry a public node — seed the paid
> endpoint here and profile mode will not displace it. Leave it unset only if the public node in the
> profile is genuinely what you want.

```sh
# RPC
for kv in \
  OXIDE_ACCOUNT_L1_RPC_URL=https://sepolia.example/rpc ; do
  aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString \
    --name "/obsidion/staging/account-service/${kv%%=*}" --value "${kv#*=}"
done

# SignedTerms schedules — fee-token base units (18-dp DAI).
# Standard: $4.90 fee, $9.50 minimum, the minimum matching the deployment's RegistrationController REGISTRATION_MIN.
# Reduced (earned tags): $4.40 minimum plus default sweep-fee.
for kv in \
  ACCOUNT_REGISTRATION_FEE=4900000000000000000 \
  ACCOUNT_REGISTRATION_MIN=9500000000000000000 \
  ACCOUNT_REGISTRATION_EARNED_MIN=4400000000000000000 ; do
  aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString \
    --name "/obsidion/staging/account-service/${kv%%=*}" --value "${kv#*=}"
done
```

Then confirm the fees the service signs can pay the relayer. Every signed fee must be at or above
the registration SIPA's `depositFee()`, which the service knows only as
`ACCOUNT_REGISTRATION_SWEEP_FEE` (default 0.5e18); a fee below it makes every sweep revert, so a
deposit at that address can only be refunded. Read the deployed value off the manifest's
`sipaFactory` and `pool` (2 is the registration intent):

```sh
IMPL=$(cast call "$SIPA_FACTORY" "implementationFor(address,uint8)(address)" "$POOL" 2 \
  --rpc-url "$RPC")
cast call "$IMPL" "depositFee()(uint256)" --rpc-url "$RPC"
# Must equal ACCOUNT_REGISTRATION_SWEEP_FEE if set (else 500000000000000000), and be at or below
# ACCOUNT_REGISTRATION_FEE and ACCOUNT_REGISTRATION_EARNED_FEE.
```

(`DATABASE_URL` stays `REPLACE` — the validator auto-defers it; it's written in AS-6.)

### AS-4 — Verify the domainOwner key (read-only)

- **domainOwner** — is Registry-authorized to sign `NameClaim`: derive the KMS
  key's address (`node iac/scripts/kms-eoa-address.mjs "$(terraform -chdir=iac/zkmoney-app
  output -raw domain_owner_alias)"`) and confirm it is the address the Registry trusts.
If the domainOwner is not authorized, do the Registry authorization from the
domain owner, then re-check.

### AS-5 — (removed)

There is nothing to fund: registration is paid by the user's own deposit
(`docs/proposals/registration-fee.md`); the service only signs.

### AS-6 — Bootstrap the account-service database (writes `DATABASE_URL`)

`rds-bootstrap.sh` now includes `account-service`. Run it from the bastion
exactly as in **Step 5c** — idempotent, so a re-run only adds the new DB + role
and writes `/obsidion/staging/account-service/DATABASE_URL`.

### AS-7 — Apply schema migrations

The roll applies them. `packages/backend/images.json` declares a migration entry
for account-service and zkmoney-api, so `ecs-roll.sh` runs `src/db/migrate.ts` as
a one-off Fargate task on the newly registered revision before it updates the
service; a non-zero exit fails the deploy with the service still on its previous
revision. The runner resolves `DATABASE_URL` from SSM exactly as the app does, so
nothing needs it in the task definition. After the migrations it seeds `name_blocklist`
from `src/db/seed/reservedNames.ts` under the wire domain the tier's profile pins, so a
roll that adds names to the list also adds their rows; a tier whose profile pins no
domain fails the migration task rather than seeding nothing.

Nothing to do here on a normal deploy. Two cases still need the manual path —
seeding a database before its first roll, and repairing a tier whose schema
drifted out of band. Tunnel RDS to a local checkout and run the same `migrate.ts`:

```sh
# 1) forward RDS:5432 to localhost through the bastion (SSM; no repo on the bastion)
aws ssm start-session --region eu-west-2 \
  --target "$(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/zkmoney-app output -raw bastion_instance_id)" \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters "{\"host\":[\"$(TF_DATA_DIR=.terraform-staging terraform -chdir=iac/zkmoney-app output -raw rds_endpoint)\"],\"portNumber\":[\"5432\"],\"localPortNumber\":[\"5432\"]}"

# 2) in another shell, from a local oxide-bump checkout — take the SSM DATABASE_URL,
#    rewrite the host to localhost:5432, and KEEP the ?sslmode=no-verify query:
DB=$(aws ssm get-parameter --region eu-west-2 --with-decryption \
  --name /obsidion/staging/account-service/DATABASE_URL --query Parameter.Value --output text)
DATABASE_URL="$(echo "$DB" | sed -E 's#@[^/]+/#@localhost:5432/#')" \
ENS_DOMAIN=oxidestaging.eth \
  pnpm --filter @obsidion/account-service db:migrate    # ENS_DOMAIN: the blocklist seed's wire domain
```

The migrations are idempotent — DDL is `CREATE … IF NOT EXISTS`, and `008`'s data
purge is predicate-guarded so re-runs are no-ops; the service role has
`GRANT ALL ON SCHEMA public`, enough for both. Fallback: paste the
`packages/backend/account-service/src/db/migrations/*.sql` files as heredocs
into a bastion `psql` session.

A release carrying a data migration (first: `008`, the plaintext-identity purge)
still wants a second run **after** the AS-8 roll, to purge rows the outgoing task
generation wrote during the ECS overlap. Correctness never depends on it (new code
cannot match pre-`008` rows), so a missed run degrades retention timing, not
behavior.

### AS-8 — Flip `track_deployed_image`, re-roll, smoke

```sh
# track is back to its default (true) — no override needed
cd iac/zkmoney-app && TF_DATA_DIR=.terraform-staging terraform apply -var environment=staging
aws ecs update-service --region eu-west-2 \
  --cluster obsidion-staging-cluster --service obsidion-staging-account-service \
  --force-new-deployment >/dev/null
aws ecs wait services-stable --region eu-west-2 \
  --cluster obsidion-staging-cluster --services obsidion-staging-account-service
curl -fsS -o /dev/null -w '%{http_code}\n' https://account.staging.zk.money/health
```

Every mutating route is gated by the wallet's own bootstrap-key signature
(`x-obsidion-bootstrap-signature`) on every platform, so there is no
per-platform credential to enable. The CloudFront origin-request policy forwards
that header; a 401 `missing credentials` on a gated call through the edge means the
whitelist and the service's `CREDENTIAL_HEADERS` disagree.

### Startup gates (all must pass for `/health`)

The task fails closed on boot unless:

1. the profile at `CONFIG_PROFILE_URL` identifies as `CONFIG_EXPECTED_PROFILE_ID` on
   `NETWORK`, and its oxide manifest agrees with it about the chain id;
2. the manifest carries a non-zero `Registry`;
3. with a `RegistrationController` in the manifest, `ACCOUNT_REGISTRATION_{FEE,MIN}` are set (AS-3).

A `/health` 200 means all passed. A crash-loop past AS-8 means one didn't — the boot
log's `account-service.config.resolved` event (or the refusal before it) names the
side that lost; check `/ecs/obsidion-staging-account-service`.

> **Test-mode posture (security).** `IS_TEST_MODE` makes the bootstrap-key gate a
> pass-through and switches the rate limiter off, so any caller can claim any free
> tag — and a test-mode wallet presents the placeholder keyId `test`, breaking the
> campaign↔wallet same-keyId hand-off. Both tiers run with it off
> (`account_service_test_mode = false`; sandbox/CI only); prod additionally refuses
> it three ways (module validation, `environment.tf`, and the always-declared
> task-def keys). The paired wallet-build knob is
> `WEB_WALLET_ACCOUNT_SERVICE_TEST_MODE` on the `staging` and `Preview` GitHub
> Environments — leave it unset (testnet builds fail closed to the real gate); a
> test-mode wallet against a real-mode tier 401s on every gated route.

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
`DATABASE_URL`; `seed-secrets.sh` covers the rest of the bundle — it generates
`ANALYTICS_PEPPER` (the paylink-analytics join-key pepper), `METRICS_KEY`, and
`POSTHOG_PAYLINK_PEPPER`, and prompts for the optional `POSTHOG_STAGING_API_KEY` (see
step 3c). Steps mirror AS-1 → AS-8:

1. **Build the image** — dispatch `CD — Backend APIs` with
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
   join for a full 30-day claim window. When you do rotate,
   bump `ANALYTICS_PEPPER_VERSION` alongside it so history stays partitioned.
3c. **(Optional) arm PostHog** — the seeder generates `POSTHOG_PAYLINK_PEPPER`
   unconditionally, so the PostHog dual-write arms on a single
   value: answer the `zkmoney-api/POSTHOG_STAGING_API_KEY` prompt with the project API
   key, or leave it empty — forwarding stays off, Postgres is unaffected, and
   the key can be seeded later (`seed-secrets.sh` skips live values, so a
   re-run only fills the gap). The host defaults to PostHog US Cloud; set
   `POSTHOG_HOST` in the task definition to override. Rotating the paylink
   pepper re-keys every exported link id — PostHog paylink funnels break across
   the rotation; Postgres history is untouched. If staging forwarding was already configured, store its existing token under `POSTHOG_STAGING_API_KEY` before deploying; `POSTHOG_API_KEY` is no longer read. The same rename applies to dev/staging campaign secrets (see the [metrics environment guide](../../docs/analytics/environments.md)).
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
   `curl https://api.staging.zk.money/health` (DB-backed — a 200 proves
   Postgres is reachable), then POST a test event through the edge and confirm
   the stored `user_agent` is the client's, not "Amazon CloudFront".
6. **Configure the wallet proxy** — deploy with the tier’s `/svc/usage` route and matching ingest key, then verify events through that route. Hosted wallet builds select this path automatically. Follow [Metrics environments](../../docs/analytics/environments.md) for destination checks and rollout steps.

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

A deployment's contracts are one version document in the config-service
bucket (`profiles/v5/<version>.json`); `profiles/v5/current.json` is a copy of the
live one. Roll back by copying the previous version over it — the bad version
stays in the store:

```sh
read -r BUCKET < <(.github/scripts/read-ssm-facts.sh staging config-service/bucket)
read -r DIST < <(.github/scripts/read-ssm-facts.sh staging config-service/distribution-id)
aws s3 ls "s3://${BUCKET}/profiles/v5/"                    # pick the previous version
aws s3 cp "s3://${BUCKET}/profiles/v5/<previous-version-id>.json" "s3://${BUCKET}/profiles/v5/current.json" \
  --cache-control "max-age=60, must-revalidate" --content-type application/json \
  --metadata-directive REPLACE
aws cloudfront create-invalidation --distribution-id "${DIST}" --paths /profiles/v5/current.json
```

The copy carries the 60-second TTL and the invalidation reaches the edge. Then
force a new deployment of `account-service`
(it resolves the profile once at boot); the cron picks the pointer up on its
next hourly fire and wallets on their next load.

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
   Bump `CLAIM_FPC_PASSWORD` (the salt is oxide's published `fpcBeneficiarySalt`) and re-run the contracts
   deploy: the config-drift gate throws on the in-place instance by design,
   and the bump is what moves the address so a fresh instance deploys bound
   to the KMS pubkey.

## Prod-backed wallet previews (one-time host bring-up)

`preview-prod` on a PR publishes its wallet and campaign bundles — built against PROD's backend —
to `https://wallet-pr-<n>.preview.zk.money` and `https://launch-pr-<n>.preview.zk.money`, one
preview host in THIS account under its own passkey namespace (docs/deploy-runbook.md §3.7 has the
model). In order:

1. **Zone.** Apply `iac/accounts/staging` (workstation): creates the `preview.zk.money` hosted
   zone. Note `terraform output preview_zone_name_servers`.
2. **Delegation — the only prod change.** Confirm that NS set matches the `preview` entry in
   `iac/accounts/prod/dns.tf` and apply that root. `dig NS preview.zk.money` must answer
   before step 3: the certificate validates inside the new zone.
3. **Host.** Apply `iac/zkmoney-app` as staging: the `*.preview.zk.money` us-east-1 certificate,
   the wildcard record, the `obsidion-staging-web-wallet-prod-previews` bucket + distribution
   (both apps; `/api/*` origin `api.launch.zk.money`) + KVS,
   `github-actions-web-wallet-prod-preview-staging`, and the
   `web-wallet/prod-preview/{bucket,distribution-id,host-zone}` facts. Note
   `terraform output web_wallet_prod_preview_publish_role_arn` and
   `web_wallet_prod_preview_auth_kvs_arn`. The distribution sits behind its own WAF ACL (managed groups
   and rate rule block; geo counts).
4. **Gate.** The host sets `basic_auth_required = false`, so both previews are public while
   `preview-basic-auth` is absent. To gate both hosts, write that key into the KVS
   (`aws cloudfront-keyvaluestore put-key --kvs-arn <arn> --if-match <etag> --key preview-basic-auth --value 'Basic <base64(user:pass)>'`)
   with a credential distinct from staging's. A present key challenges; a KVS error returns 503.
   Keep the separate `origin-secret` key for campaign API paths.
5. **Campaign stamp (prod).** From `packages/launch-campaign-web`, run
   `pnpm build:api-lambda`, then apply `iac/launch-campaign` as prod. That apply gives the API and
   authorizer Lambdas `CAMPAIGN_PREVIEW_HOST_SUFFIX` and keys the authorizer cache on
   `x-forwarded-host`. Terraform's `ignore_changes` means the apply does not update code on an
   existing Lambda, so run
   `pnpm deploy:backend prod` to upload this change to both the API and authorizer. Generate a
   fresh `CAMPAIGN_PREVIEW_ORIGIN_SECRET` (distinct from both canonical origin stamps), add it to
   the prod API secret together with `https://*.preview.zk.money` in `TRUSTED_ORIGINS`, and recycle
   the readers with `pnpm secrets:push prod`. Reset the HTTP API authorizer cache using the command
   in `iac/launch-campaign/README.md`, then write that same preview secret as `origin-secret` into
   the prod-preview KVS above.
6. **GitHub.** Environment `web-wallet-preview-prod`: deployment branch policy **`next` only**,
   one variable `AWS_PREVIEW_ROLE_ARN` = the role above (it publishes both apps' prod-backed
   previews and runs their cleanup); nothing PR-triggered may ever be attached to it. Environment
   `preview-prod` (same branch policy as `Preview`, variables only, no role):
   `WEB_WALLET_PREVIEW_{NETWORK=mainnet, HOST_ZONE=preview.zk.money, ADMISSION_GATE=true, CONFIG_PROFILE_URL=https://cdn.zk.money/profiles/prod-v5.json,
   CONFIG_EXPECTED_PROFILE_ID=prod-v5, ACCOUNT_SERVICE_URL=https://account.zk.money, NODE_URL,
   NODE_API_KEY, L1_RPC_URL, PREDICATE_VERIFICATION_HASH, PREDICATE_CHAIN}` copied from
   `production`, `WEB_WALLET_GOOGLE_CLIENT_ID`, `LAUNCH_CAMPAIGN_PREVIEW_HOST_ZONE=preview.zk.money`,
   and the campaign set `LAUNCH_CAMPAIGN_PREVIEW_{SITE_ORIGIN=https://launch.zk.money,
   ENS_DOMAIN=zk.money, WALLET_URL=https://wallet.zk.money,
   REGISTRATION_*, WALLETCONNECT_PROJECT_ID}` copied from `launch-campaign-production`. Leave
   `LAUNCH_CAMPAIGN_PREVIEW_ZKMONEY_API_URL` unset (or staging's
   `https://wallet.staging.zk.money/svc/usage`): every preview is a staging-metrics bundle, and a
   prod value fails the build. Variables, not secrets: every value is already baked into a public
   prod bundle. The existing `Preview` environment carries
   `LAUNCH_CAMPAIGN_PREVIEW_HOST_ZONE=launch.staging.zk.money`, which every `preview-full` build
   now needs (the wallet no longer derives it from the site origin); keep it. Labels `preview-prod`
   and `preview-keep`.
7. **Google sign-in (optional).** Open one long-lived PR that is never merged, label it
   `preview-prod` + `preview-keep`, register `https://wallet-pr-<n>.preview.zk.money`
   (+ `/auth/google/callback`) on the prod Google client, and record its number here:
   **PR #____**. The nightly cleanup skips an open PR carrying `preview-keep`; the bucket's 14-day
   lifecycle still expires its objects, so push to the PR when the host goes dark — same number,
   same host, the registration survives.

Before the first preview, confirm prod's node gateway and L1 RPC keys accept a
`*.preview.zk.money` origin (staging's accept `*.staging.zk.money`; prod's allowlists may differ),
that the enclave endpoint in the prod profile answers CORS for it, that Predicate accepts
staging's key for prod's policy hash, and — before applying the authorizer change to dev — that
Vercel's rewrite proxy delivers `x-forwarded-host` to the dev campaign API (the CloudFront edges
write it themselves).

## What you do not need to do

- **No host SSH, no `docker compose`.** Staging is ECS/Fargate; the only "box"
  is the bastion, reached via SSM Session Manager solely for `rds-bootstrap.sh`
  and ad-hoc `psql`.
- **No re-tagging `latest` in ECR** — the repo is IMMUTABLE; every deploy pushes
  a new `<service>-<sha>` tag and pins it via `-var '<service>_image_tag=<sha>'`.
- **No key material handling for account-service.** Its one operator signer
  (domainOwner) is an AWS-managed KMS key — created by the apply, no import
  ceremony, no raw key to seed. Nothing on-chain to fund: registration is paid by
  the user's own deposit.

## Account-service configuration resolution

Account-service is profile-fed on every tier: the Registry, RegistrationController and chain id come
from its config profile and the oxide manifest that profile points at, resolved once at boot —
re-roll the service after an oxide stack move or a profile cutover (resolution is never refreshed
in place). Verifying a roll:

1. Check the `account-service.config.resolved` boot event against **both** sources, which are not
   interchangeable:
   - against the fetched profile: `profileId`, `versionId`, `network`
   - `l1Rpc` is logged as host + digest, never the URL — the endpoint is a keyed credential. Check the
     host is the paid provider, and compare the digest across deployments to spot a silent change
   - against the selected manifest: `registry`, `registrationController`, `manifestGitSha`
   - `chainId` against both — that cross-source check is the one worth re-reading by hand

   ```sh
   aws logs tail /ecs/obsidion-staging-account-service --since 10m --region eu-west-2 \
     --filter-pattern '"account-service.config.resolved"'
   ```
2. Exercise the signing surface: one `/domain/sign` NameClaim accepted on-chain — and, once the
   manifest carries a controller, confirm the response carries `terms` whose `register()` lands.

The task definition still carries `OXIDE_ACCOUNT_CHAIN_ID` for an image that predates the profile —
unread by a profile-fed one. **`OXIDE_ACCOUNT_L1_RPC_URL` stays.** It is
the one value the env deliberately wins on: the profile is served publicly so its `l1RpcUrl` can
only be a public node, and removing the secret would move a funded operator onto that shared node
on the next boot.

Rolling before publishing is a crash loop by design — the boot is fatal on a missing or mismatched
document. The bridge removes every silent failure mode and leaves the loud one.
