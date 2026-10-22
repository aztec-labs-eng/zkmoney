# targets/ — non-secret deployment-target metadata

One JSON file per deploy target, read by `scripts/deployctl` (shell) and, over time, the
TypeScript layer packages. Everything here is public-by-nature identity metadata — account
IDs, region, chain, and SSM prefixes. Secrets never live here; they stay in SSM/Secrets
Manager and are resolved at the consumption point.

| Field          | Meaning                                                                 |
| -------------- | ----------------------------------------------------------------------- |
| `target`       | Target name; must match the filename.                                   |
| `awsAccountId` | The AWS account this target deploys into. `deployctl` refuses to dispatch when the ambient credentials belong to any other account. |
| `awsRegion`    | Primary region (both targets are locked to eu-west-2).                  |
| `network`      | Chain the target deploys contracts against: `testnet` or `mainnet`.     |
| `ssmPrefix`    | The target's SSM namespace root. Non-secret published facts live under `<ssmPrefix>/facts/…` (written by `iac/zkmoney-app`, see `ssm-facts.tf`); service secrets live under `<ssmPrefix>/<service>/…`. Facts consumers get IAM on the facts subtree only, never the whole prefix. |
| `assets`       | Optional. The assets the wallet holds beside DAI, each `{symbol, portal}` with its portal in the tier's oxide manifest. The deploy's profile lists DAI at its pinned deployment, sUSDS at the portal the pinned deployment's Sky escrow factory serves (read on L1 by the contracts deploy, so it need not be listed; a listed sUSDS must match), then these, each pinned to the cut its manifest entry names. |
Account-bootstrap identity (`iac/accounts/` itself) is deliberately absent: it mints these
roles, so it is not a target the tooling can act on. GitHub Actions resolves those roles from
repository or environment secrets; local runs use the ambient AWS credential chain.
