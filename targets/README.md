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
| `portals`      | Optional. The profile version's `portals`: `main`, the portals Main may sit on, `savings`, each `{id, portal, base, conversion}`, and `invest`, each investing asset's `{id, portal, base, conversion, price, path?, maxSlippageBps?, pairs?}`. Every portal and base must be a bridge of the deployment the deploy pins, or the compose fails. Moves record a savings `id`, so it never changes, and its entry stays while anyone may hold its shares. |
| `holdings`     | Optional. The profile version's `holdings`, in the order the wallet shows them. Each must be a holding of the pinned deployment. |
| `holdingCopy`  | Optional. The profile version's `holdingCopy`: each holding's words, written as they show. |
| `invest`       | Optional. The profile version's `invest`: the investing assets the wallet shows, in order, each a `portals.invest` id that the pinned deployment holds. Never listed in `holdings`. |
| `investCopy`   | Optional. The profile version's `investCopy`: each investing asset's words. On a mainnet target each listed asset needs at least one `terms` link, or the compose fails. |
Account-bootstrap identity (`iac/accounts/` itself) is deliberately absent: it mints these
roles, so it is not a target the tooling can act on. GitHub Actions resolves those roles from
repository or environment secrets; local runs use the ambient AWS credential chain.
