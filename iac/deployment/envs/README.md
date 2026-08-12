# envs/ — non-secret identity for each deployment environment

One JSON file per environment, next to the root that builds it, read by `scripts/deployctl`
(shell) and the TypeScript layer packages. Everything here is public-by-nature identity —
account id, region, SSM namespace, chain, config profile. Secrets never live here; they stay
in SSM/Secrets Manager and are resolved at the consumption point.

| Field          | Meaning                                                                 |
| -------------- | ----------------------------------------------------------------------- |
| `env`          | Environment name; must match the filename and `-var environment=`.       |
| `awsAccountId` | The account this environment deploys into. `deployctl` refuses to dispatch when the ambient credentials belong to any other account. |
| `awsRegion`    | Primary region (both environments are locked to eu-west-2).             |
| `ssmPrefix`    | The environment's SSM namespace root. Published non-secret facts live under `<ssmPrefix>/facts/…` (written by `environment.tf`); service secrets live under `<ssmPrefix>/<service>/…`. Facts consumers get IAM on the facts subtree only, never the whole prefix. |
| `network`      | The chain this environment deploys contracts against: `sandbox`, `testnet`, or `mainnet`. |
| `profile`      | The config profile this environment publishes — `profiles/<profile>.json`. Environments whose profile does not exist yet (prod) cannot reconcile. Band ids are allocated from release provenance and never belong here. |

Account-bootstrap identity (`iac/accounts/`) is deliberately absent: it mints the roles the
deploy path assumes, so it is not an environment the tooling can act on. Role ARNs are absent
for the same reason they are not duplicated anywhere else — Terraform owns them, and they are
derivable from the account id.
