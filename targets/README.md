# targets/ — non-secret deployment-target metadata

One JSON file per deploy target, read by `scripts/deployctl` (shell) and, over time, the
TypeScript layer packages. Everything here is public-by-nature identity metadata — account
IDs, region, role ARNs, SSM prefixes. Secrets never live here; they stay in SSM/Secrets
Manager and are resolved at the consumption point.

| Field          | Meaning                                                                 |
| -------------- | ----------------------------------------------------------------------- |
| `target`       | Target name; must match the filename.                                   |
| `awsAccountId` | The AWS account this target deploys into. `deployctl` refuses to dispatch when the ambient credentials belong to any other account. |
| `awsRegion`    | Primary region (both targets are locked to eu-west-2).                  |
| `ssmPrefix`    | The target's SSM namespace root. Non-secret published facts live under `<ssmPrefix>/facts/…` (written by `iac/deployment`, see `ssm-facts.tf`); service secrets live under `<ssmPrefix>/<service>/…`. Facts consumers get IAM on the facts subtree only, never the whole prefix. |
| `roles`        | GitHub-OIDC role ARNs for this target (defined in `iac/accounts/`): `deploy` (backend/contracts deploys), `infra` (terraform apply of `iac/deployment`), `infraPlan` (read-only plan role, where one exists). Prod currently uses `github-actions-admin-prod` for both. |
| `contracts`    | `network` — which network (`sandbox`/`testnet`/`mainnet`) this target's contract deploys write ledger slots for. |
| `backend`      | The target's service table: `services.<name>` → `{image, kind}` (`kind: service` rolls and waits for stability, `scheduled` only registers the task def), consumed by the deploy workflows' matrix resolvers and `deployctl backend deploy` alike. A service absent here is deferred from the target. `buildCache` gates the registry buildcache (prod builds from scratch, deterministic). Image build recipes live in `packages/backend/images.json`. |

Account-bootstrap identity (`iac/accounts/` itself) is deliberately absent: it mints these
roles, so it is not a target the tooling can act on.
