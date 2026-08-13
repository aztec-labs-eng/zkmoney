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
| `ssmPrefix`    | Root of the target's published facts: app infra writes non-secret outputs as SSM parameters under this prefix; consumers resolve them there instead of being fed env vars. |
Account-bootstrap identity (`iac/accounts/` itself) is deliberately absent: it mints these
roles, so it is not a target the tooling can act on. GitHub Actions resolves those roles from
repository or environment secrets; local runs use the ambient AWS credential chain.
