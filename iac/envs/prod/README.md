# envs/prod

**Empty by design.** Mainnet IaC is gated behind a separate working session
and reviewer set. The directory exists so the per-env layout is visible and
so nobody is tempted to graft prod into the staging root.

## When this gets populated

After `envs/staging/` reaches its target shape (ECS/RDS/ALB/EventBridge/SQS,
not just the address-registry bucket) and runs cleanly for at least one full
release cycle, copy the staging root in here as a starting point and tighten:

- `allowed_refs` to `["refs/tags/v*"]` only — no branch deploys.
- A `required_reviewers` GitHub environment configured out-of-band.
- `recovery_window_in_days = 30` on every secret (vs. 7 elsewhere).
- A separate AWS account if the org has one — the per-env-folder pattern
  composes cleanly with separate accounts via different `provider "aws"`
  profiles.

The promise: the only meaningful difference between `envs/staging/` and
`envs/prod/` is network (testnet vs mainnet), account, and reviewers. If
staging works, prod works.

Until then: do not add resources here.
