# Secrets — SSM as the single store, one manifest

`manifest.json` is the single definition of every deploy-time secret and variable, per tier
(`tiers` on each entry). The values live ONLY in SSM Parameter Store (`/obsidion/<tier>/…`, all
SecureString); nothing here is mirrored into GitHub. Three consumers, one surface:

| Piece | Role |
| --- | --- |
| `iac/scripts/seed-secrets.sh <env> [--rotate <path>]` | Human-run, writes SSM directly. Prompts or generates each entry; a parameter already holding a real value is skipped — overwriting a live value needs an explicit `--rotate <path>`, one key per run, so a routine seeding can never rotate anything. |
| `.github/scripts/sync-oxide-pins.sh <target>` | The one deploy-time writer, for `derived` entries only (`OXIDE_ACCOUNT_REGISTRY` on both tiers; `OXIDE_ACCOUNT_FACTORY` on staging — public addresses from the oxide env manifest, precedence mirroring `extractOxideEnvTuple`; a zero address is refused). Runs in `deployctl all deploy`'s gate phase and by hand after an oxide stack move; a changed pin prints `PIN MOVED` in the log. Prod's `OXIDE_ACCOUNT_FACTORY` is deliberately NOT derived: mainnet's oxide manifest carries only a zero placeholder, so the value is our self-deployed factory recorded in address-registry `l1Addresses.mainnet.factory` and seeded/rotated by the operator. |
| `iac/scripts/validate-secrets.sh` | Pre-roll gate: every required manifest key exists, nothing holds `REPLACE`/empty. Fails closed. |

`class` marks an entry public (`var`) or sensitive (`secret`) for readers of this manifest; the
storage treatment is identical. `default` feeds the seeder's prompt.

Deliberately outside the manifest: `*/DATABASE_URL` (created in-band by `rds-bootstrap.sh`, never
seeded), prod's domainOwner key (KMS import, not SSM), and the ad-hoc operational params the
staging runbook documents (`FREEZE`, `OXIDE_ACCOUNT_X_REDIRECT_URI`).

Terraform never touches values: `iac/modules/lib/service-secret` computes IAM path/ARN patterns
only, so no secret can enter TF state. Adding a manifest entry needs no apply — seed it and the
task roles' path-wildcard grants already cover it.

## Roles

Seeding and rotation are operator actions with operator credentials. `sync-oxide-pins.sh` runs
under whichever identity drives the deploy (staging: `github-actions-admin-staging` behind the
staging environment's branch policy; prod: the admin-backed deploy role behind the production
environment's required reviewers).
