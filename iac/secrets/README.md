# Secrets — SSM as the single store, one manifest

`manifest.json` is the single definition of every deploy-time secret and variable, per tier
(`tiers` on each entry). The values live ONLY in SSM Parameter Store (`/obsidion/<tier>/…`, all
SecureString); nothing here is mirrored into GitHub. Two consumers, one surface:

| Piece | Role |
| --- | --- |
| `iac/scripts/seed-secrets.sh <env> [--rotate <path>]` | Human-run, writes SSM directly. Prompts or generates each entry; a non-mirror parameter already holding a real value is skipped, while a mirror is compared with its source — overwriting a live value needs an explicit `--rotate <path>`, one key per run, so a routine seeding can never rotate anything. |
| `iac/scripts/validate-secrets.sh` | Pre-roll gate: every required manifest key exists, nothing holds `REPLACE`/empty. Fails closed. |

`class` marks an entry public (`var`) or sensitive (`secret`) for readers of this manifest; the storage treatment is identical. `default` feeds the seeder's prompt. `source: mirror:<path>` creates a same-tier consumer copy for IAM containment. Seeding and validation fail when a live source is missing its mirror, values differ, or an optional source has been removed while a stale mirror remains; neither script deletes parameters.

Deliberately outside the manifest: `*/DATABASE_URL` (created in-band by `rds-bootstrap.sh`, never
seeded), prod's domainOwner key (KMS import, not SSM), and the ad-hoc operational params the
staging runbook documents (`FREEZE`, `OXIDE_ACCOUNT_X_REDIRECT_URI`).

Terraform never touches values: `iac/modules/lib/service-secret` computes IAM path/ARN patterns
only, so no secret can enter TF state. Adding a manifest entry needs no apply — seed it and the
task roles' path-wildcard grants already cover it.

## Roles

Seeding and rotation are operator actions with operator credentials; no deploy-time writer
exists — the deploy pipeline only reads.
