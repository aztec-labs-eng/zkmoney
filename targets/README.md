# targets/ — non-secret deployment-target metadata

One JSON file per legacy deploy target, read by `@obsidion/deployctl`. Playground deployments derive their identity from the deployment name; see the [runbook](../docs/named-deployments.md). Everything here is public-by-nature identity metadata — account IDs, region, chain, and SSM prefixes. Secrets never live here; they stay in SSM/Secrets Manager and are resolved at the consumption point.

| Field          | Meaning                                                                 |
| -------------- | ----------------------------------------------------------------------- |
| `target`       | Target name; must match the filename.                                   |
| `awsAccountId` | The AWS account this target deploys into. `deployctl` refuses to dispatch when the ambient credentials belong to any other account. |
| `awsRegion`    | Primary region (both targets are locked to eu-west-2).                  |
| `network`      | Chain the target deploys contracts against: `testnet` or `mainnet`.     |
| `ssmPrefix`    | The target's SSM namespace root. Non-secret published facts live under `<ssmPrefix>/facts/…` (written by `iac/zkmoney-app`, see `ssm-facts.tf`); service secrets live under `<ssmPrefix>/<service>/…`. Facts consumers get IAM on the facts subtree only, never the whole prefix. |
| `domain`       | DNS suffix the tier's hosts live under. `deployctl` builds the wallet, CDN, paylink, account-service and zkmoney-api URLs from it. |
| `zkmoneyApi`   | Whether the tier runs zkmoney-api, so whether it has an `api.<domain>` URL. |
| `assets`       | Optional. The assets the wallet holds beside DAI, each `{symbol, portal}` with its portal in the tier's oxide manifest. The deploy's profile lists DAI at its pinned deployment, then these, each pinned to the cut its manifest entry names. |
| `portals`      | Optional. The profile's `portals`, copied as written: `main` lists the portals whose tokens the deposit surfaces offer, the pinned one among them, and `savings` lists each savings portal. With it, a bridge that the oxide manifest adds shows nowhere until this file names its portal. Without it, the wallet offers every bridge that no manifest feature binds. |
Account-bootstrap identity (`iac/accounts/` itself) is deliberately absent: it mints these
roles, so it is not a target the tooling can act on. GitHub Actions resolves those roles from
repository or environment secrets; local runs use the ambient AWS credential chain.
