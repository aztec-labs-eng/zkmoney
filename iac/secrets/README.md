# iac/secrets

Every deploy-time secret and setting for every tier is listed once, in [`manifest.json`](manifest.json). Values live only in SSM Parameter Store as SecureStrings under `/obsidion/<tier>/`. Nothing is copied into GitHub, and Terraform never sees a value.

```mermaid
flowchart LR
  manifest["manifest.json<br/>what must exist"] --> seed["seed-secrets.sh<br/>operator, by hand"]
  seed --> ssm[("SSM /obsidion/tier/service/*")]
  boot["rds-bootstrap.sh"] -->|"DATABASE_URL"| ssm
  manifest --> validate["validate-secrets.sh<br/>deploy gate"]
  ssm --> validate
  ssm -->|"read at boot,<br/>own path only"| svc["ECS services,<br/>svc proxy Lambda"]
  ssm -->|"deploy/*"| deploy["Contract deploy"]
```

Terraform's [`service-secret`](../modules/lib/service-secret) module only computes each service's SSM path and the IAM grant for it. Adding a key needs no apply: the service's role already covers its whole path.

## Layout

| Path | Read by |
| --- | --- |
| `common/*` | Every service |
| `deploy/*` | The contracts deploy only |
| `account-service/*`, `zkmoney-api/*` | That service's task role only |
| `web-wallet/*` | The svc proxy Lambda |
| `launch-campaign-facts/*` | The campaign's facts forwarder (staging, prod) |
| `oxide-periphery/<target>/*` | The periphery deploy for that wallet target ([`oxide-periphery`](../oxide-periphery/README.md)). Its manifest entries are not `required`, so the app's deploy gate never waits for them |

## Manifest entries

```json
{
  "path": "zkmoney-api/METRICS_KEY",
  "class": "secret",
  "source": "generate:hex32",
  "tiers": ["dev", "staging", "prod"],
  "required": true,
  "desc": "Ingest key the svc proxy sends as x-metrics-key"
}
```

| Field | Meaning |
| --- | --- |
| `path` | Key under `/obsidion/<tier>/` |
| `class` | `secret` or `var`. For readers only; both are stored as SecureString |
| `source` | `prompt` (ask the operator), `generate:<kind>` (`fr`, `hex32`, `password31`, `secp256k1`), or `mirror:<path>` (copy another key) |
| `tiers` | Which tiers need it |
| `required` | Whether the deploy gate fails without it |
| `default` | Optional per-tier prompt default |
| `desc` | What it is for |

A mirror gives a service its own copy of a shared value, so its IAM grant can stay on its own path. For example `account-service/AZTEC_NODE_API_KEY` mirrors `deploy/AZTEC_NODE_API_KEY`. Seeding and validation fail if a mirror differs from its source.

## Seed a tier

```sh
iac/scripts/seed-secrets.sh <env>
```

It skips anything already set, so it is safe to re-run. It never overwrites a live value. Generated values are also written to a `0600` backup file: put them in the team vault, then delete the file.

## Playground deployments

`seed-secrets.sh playground/p003` resolves the existing manifest without prompts. Shared SecureStrings live under `/obsidion/plyg/defaults/<path>`; `/obsidion/plyg/defaults/v5/<path>` and `/v6/<path>` take precedence for that generation. Set the RPC, node credentials, funded L1 key, Google client ID, and matching domain-owner key once there. GitHub's existing node and archive variables remain defaults when SSM does not supply them.

Deployment overrides live under `/obsidion/plyg/deployments/p003/overrides/<path>`. Generated values are saved under `generated/<path>`. The service paths contain the resolved copies consumed by existing loaders. Each deploy refreshes inherited values and mirrors, retains generated values, and applies explicit overrides first. Invocation node and archive overrides take precedence for that run. Remove a saved override to resume using its default. Edit the override or shared default rather than editing a resolved service copy.

The manifest's optional `playgroundSource` overrides `source` for playground. The funding key and ClaimFPC password require configured defaults or deployment overrides. Populate the ClaimFPC default from the existing Oxide secret during setup; the deployer reads only the configured playground value. The contract deploy checks the resulting ClaimFPC address and domain-owner key against the selected Oxide deployment. Missing required defaults or AWS read failures stop preparation without printing values.

Normal full deployments prepare secrets, application infrastructure, and the database automatically. `pnpm deployctl infra deploy --target playground/p003` provisions those resources without deploying application code. Playground database bootstrap saves its password before creating the role so a retry uses the same credential.

## Add a secret

1. Add an entry to `manifest.json`.
2. Run `iac/scripts/seed-secrets.sh <env>` for each tier in `tiers`. Only the new key is prompted.
3. Make the service read it, then deploy or [re-roll](../docs/operations.md#re-roll-a-service).

## Change one value

```sh
iac/scripts/seed-secrets.sh <env> --rotate <path>
```

One key per run, so a routine seed can never rotate anything. Rotating a source does not update its mirrors; rotate each mirror too, or validation fails. Then re-roll the services that read it (the svc proxy picks changes up within 5 minutes).

Some values are dangerous to rotate. Read the service's notes first: [service runbooks](../docs/services.md).

## Check before a deploy

```sh
TIER=<env> iac/scripts/validate-secrets.sh
```

The same check runs in every deploy's `prepare` job and blocks it on any missing, empty or `REPLACE` value.

## Not in the manifest

| Value | Where it comes from |
| --- | --- |
| `<service>/DATABASE_URL` | Written by `iac/scripts/rds-bootstrap.sh` |
| account-service domain-owner key (staging, prod) | KMS key created by Terraform |
| `account-service/FREEZE` | One-off incident switch ([FREEZE](../docs/services.md#stop-all-signing-with-freeze)) |
| `/obsidion/<tier>/state/*` | Written by services at runtime |
| `/obsidion/<tier>/facts/*` | Plain strings written by Terraform for deploy scripts |
| `oxide-periphery/<target>/runtime/l1-observer/state` | Written by the L1 observer at runtime |
| `oxide-periphery/<target>/relayer/<relayer_id>/release` | A relayer's release settings, written by Terraform ([`oxide-periphery`](../oxide-periphery/services.md)) |
| `oxide-periphery/<target>/deploy/*` Strings | The Oxide periphery deploy's plain settings (`AZTEC_NODE_URL`, `L1_DEPLOYERS`, the owner addresses), which the observer and the relayers read without decryption. `node dist/cli.js seed_aws_params <Oxide environment> --vars-only` in `packages/tooling/l1-deployer` writes them for the target that deploys that environment ([`env.json`](../oxide-periphery/env.json)) |
| `zkmoney/<target>/shared/*` in Secrets Manager | The Oxide periphery services' shared secrets, written by an operator ([`oxide-periphery`](../oxide-periphery/services.md#write-the-shared-secrets)) |
