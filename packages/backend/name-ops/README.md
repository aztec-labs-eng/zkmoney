# Name operations

`@obsidion/name-ops` is the private, operator-only path for appending exact-name blocklist entries and adding or revoking name grants. It is deliberately outside account-service migrations: a normal backend roll cannot change live name-policy data.

The Lambda has no Function URL, API Gateway route, schedule or other event source. The only intended caller is one of the two manual GitHub Actions workflows, after approval by the target's protected GitHub environment. The workflow builds the Lambda and invocation from the exact `next` commit, then the target-specific OIDC role can only update and invoke that one function.

## Supported operations

- `blocklist.add` appends exact bare-name hashes. An identical name/reason replay is a no-op; an existing hash with a different reason rejects the whole batch. There is no remove operation.
- `grants.add` generates a random UUID and 32-byte bearer token for every name. Only each token's SHA-256 hash reaches Postgres. An identical prepared-payload replay is a no-op; any id, token or active-name collision rejects the whole batch.
- `grants.revoke` identifies each grant by both UUID and name, then sets `revoked_at` if it is still live. Unknown or mismatched rows reject the whole batch. Replays are no-ops. There is no delete or un-revoke operation.

Every batch is validated before credentials are acquired and again inside the Lambda. The database work is one transaction under an advisory lock, so a mixed or partially applied batch cannot be committed. Neither the Lambda logs nor workflow summaries contain names, bearer tokens or token hashes.

The reviewed source batches contain plaintext names. The Lambda resolves the target's current ENS domain and stores only `namehash(<name>.<domain>)`; plaintext names never enter Postgres.

## Batch files

Blocklist batch files live in `batches/blocklist/`:

```json
{
  "schemaVersion": 1,
  "batchId": "2026-09-15-example",
  "target": "all",
  "operation": "blocklist.add",
  "items": [{ "name": "example", "reason": "reserved" }]
}
```

`target: "all"` is allowed only for blocklist batches, so one reviewed corpus can be applied independently to staging and prod. Grant batches must name exactly one target and live in `batches/grants/`:

```json
{
  "schemaVersion": 1,
  "batchId": "2026-09-15-partner-grants",
  "target": "prod",
  "operation": "grants.add",
  "items": [{ "name": "example" }]
}
```

A revocation batch carries the non-secret id emitted in the encrypted grant bundle and repeats the expected name:

```json
{
  "schemaVersion": 1,
  "batchId": "2026-09-16-partner-revocations",
  "target": "prod",
  "operation": "grants.revoke",
  "items": [{ "id": "40cb8bf6-201e-4acb-ae80-15ae28d48953", "name": "example" }]
}
```

Names must already be canonical lowercase ENS labels accepted unchanged by the wallet's `viem/ens.normalize` rule. Preparation never trims or changes them. Commit the batch to `next`, dispatch the matching workflow from `next`, inspect the credential-free summary, then approve the target environment only if its batch id, item count, reason counts and source digest are expected. For `grants.add`, the summary also shows the exact public age recipient used to encrypt the token bundle; reject the operation unless it is the expected target recipient.

## One-time infrastructure setup

Do not enable grant operations until migration 020 and the account-service `revoked_at IS NULL` runtime guard are deployed. Migration 021 checks that the schema columns exist, but only the runtime guard makes a revoked bearer unusable.

Apply the app tier to create `obsidion-<tier>-name-ops`, its private VPC connection and exact SSM read. Run `iac/scripts/rds-bootstrap.sh` before account-service migrations so it creates the `account_service_name_ops` group and `account_service_name_ops_runtime` login; migration 021 then gives the group only `SELECT`, blocklist column inserts, grant column inserts and `revoked_at` updates.

Apply each account root to create `github-actions-name-ops-staging` and `github-actions-name-ops-prod`. Create GitHub environments named `name-ops-staging` and `name-ops-production` with required reviewers, prevent self-review, disable administrator bypass, and restrict deployment branches to `next`. Set each environment's `AWS_NAME_OPS_ROLE_ARN` secret to the matching account-root output.

Create separate age identities for staging and prod. Put only their public `age1...` recipients in repository variables `NAME_OPS_AGE_RECIPIENT_STAGING` and `NAME_OPS_AGE_RECIPIENT_PROD`; keep the private identities outside GitHub. A grant-add preparation encrypts the plaintext token bundle before artifact upload and removes the plaintext file. The approval summary displays the exact recipient used, so reviewers must compare it with the expected environment recipient. Download the encrypted artifact within its seven-day retention window and decrypt it only into the approved delivery system.

## Local validation

```sh
pnpm --filter @obsidion/name-ops build
pnpm --filter @obsidion/name-ops build:lambda
pnpm --filter @obsidion/name-ops prepare:batch -- \
  --batch packages/backend/name-ops/batches/blocklist/2026-09-15-initial-pr1189.json \
  --target staging \
  --source-sha 0000000000000000000000000000000000000000 \
  --run-id 1 \
  --actor local-operator \
  --expected-operation blocklist.add \
  --output-dir packages/backend/name-ops/.artifacts/prepared
```

Local preparation and builds do not contact AWS or Postgres. Do not invoke the Lambda manually with an ad-hoc payload: the tracked source batch, protected environment and workflow metadata are the review and audit boundary.
