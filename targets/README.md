# targets/ — non-secret deployment-target metadata

One JSON file per permanent deploy target. `@obsidion/deployctl` reads `dev`, `staging` and `prod`. The Oxide periphery's Terraform root, its deployer and its workflows read every target with an `oxidePeriphery` entry, `devnext` included. Playground deployments derive their identity from the deployment name; see the [runbook](../internal-docs/named-deployments.md). Everything here is public-by-nature identity metadata — account IDs, region, chain, and SSM prefixes. Secrets never live here; they stay in SSM/Secrets Manager and are resolved at the consumption point.

`playground.json` supplies shared playground defaults. It is not a registered periphery target. `playground-sources/global-dev.json` separately approves the bridge release URL and its Sepolia identity. Its chain values come from Oxide's `global-dev` profile at the vendored pin.

The target writer's opt-in `--bridge-manifest-url` path selects a v6 Sepolia bridge release that satisfies the playground recipe. Use `--deployment-id` or `--primary-portal` to narrow the selection. The primary Portal must be the DAI row; the other wallet rows stay available. Use `--relayer dedicated` to override the shared default.

Pass an explicit run-scoped `plyg-<name>.json` output path outside the legacy `.deploy-state/targets/` directory. The writer places `bridge-<sha256>.json` beside it. Use both files together and verify the snapshot digest before use. The periphery deployer must check live Sepolia and Aztec node identity before using the selected bridge. The target does not record RPC overrides, API keys or signer credentials. Existing deployment commands do not use this path.

| Field          | Meaning                                                                 |
| -------------- | ----------------------------------------------------------------------- |
| `target`       | Target name; must match the filename.                                   |
| `tier`         | The tier the target lives in: its AWS account, SSM root and DNS zone. Each tier's own target has the tier's name; `devnext` lives in `dev`. |
| `oxidePeriphery` | Optional. The target's Oxide periphery: its Oxide environment and its settings, [below](#oxideperiphery). `iac/oxide-periphery`, `packages/tooling/l1-deployer` and the periphery workflows read it. |
| `awsAccountId` | The AWS account this target deploys into, the wallet and the Oxide periphery alike. `deployctl`, the periphery's workflows and its deployer refuse credentials for any other account. |
| `awsRegion`    | Primary region of the wallet and the Oxide periphery (every target is locked to eu-west-2). |
| `network`      | Chain the target deploys contracts against: `testnet` or `mainnet`.     |
| `l1ChainId`    | The L1 chain ID: `1` on mainnet, `11155111` on Sepolia. `deployctl` writes it into the profile's `shared.l1ChainId`, and the periphery's deployer checks its L1 against it. |
| `ssmPrefix`    | The target's SSM namespace root. Non-secret published facts live under `<ssmPrefix>/facts/…` (written by `iac/zkmoney-app`, see `ssm-facts.tf`); service secrets live under `<ssmPrefix>/<service>/…`. Facts consumers get IAM on the facts subtree only, never the whole prefix. It is the tier's root, so `devnext` has `/obsidion/dev`. |
| `domain`       | DNS suffix the tier's hosts live under. `deployctl` builds the wallet, CDN, paylink, account-service and zkmoney-api URLs from it. |
| `zkmoneyApi`   | Whether the tier runs zkmoney-api, so whether it has an `api.<domain>` URL. |
| `claimFpcMaxFeePerGas` | Optional. The fee-per-gas, as a decimal string, that the target's ClaimFPC sponsors at, in both gas dimensions. The contracts deploy bakes it into the ClaimFPC's one-shot `configure`; without it the deploy uses `CLAIM_FPC_MAX_FEE_PER_GAS` from `@obsidion/core`. A new value on a configured ClaimFPC fails the deploy, so it ships with a new salt in the bridge's ClaimFPC seed (`packages/tooling/l1-deployer/environments/deployments/seeds/<environment>/claim-fpcs/`). The node refuses a sponsored tx while the ClaimFPC holds less than its declared gas times this fee, so fund the ClaimFPC to match. |
| `shared`       | The profile's `shared` block apart from `l1ChainId`: the XMTP environment (`xmtpEnv`) and the rollup version the profile is scoped to (`rollupVersion`). The Oxide periphery takes its rollup from the bridge factory seed it deploys, never from here. |
| `assets`       | Optional. The assets the wallet holds beside DAI, each `{symbol, portal}` with its portal in the tier's oxide manifest. The deploy's profile lists DAI at its pinned deployment, then these, each pinned to the cut its manifest entry names. |
| `portals`      | Optional. The profile version's `portals`: `main`, the portals Main may sit on, and `savings`, each `{id, portal, base, conversion}`. Every portal and base must be a bridge of the deployment the deploy pins, or the compose fails. Moves record a savings `id`, so it never changes, and its entry stays while anyone may hold its shares. |
| `holdings`     | Optional. The profile version's `holdings`, in the order the wallet shows them. Each must be a holding of the pinned deployment. |
| `holdingCopy`  | Optional. The profile version's `holdingCopy`: each holding's words, written as they show. When the target has `portals`, `holdings` or `holdingCopy`, every holding the wallet lists, by `holdings` or else the deployment's first Sky feature, must have words here, or the compose fails: the wallet takes no move into a holding without words. |

## `oxidePeriphery`

The settings of the target's Oxide periphery, which were Oxide's profile for the environment. The periphery's account, region and L1 chain ID are the target's `awsAccountId`, `awsRegion` and `l1ChainId`. Its SSM paths derive from `ssmPrefix` and the target's name: facts under `<ssmPrefix>/facts/oxide-periphery/<target>` (`iac/oxide-periphery/ssm-facts.tf`), settings and secrets under `<ssmPrefix>/oxide-periphery/<target>`. Its Terraform state key is `iac/envs/<target>/oxide-periphery/terraform.tfstate`.

| Field | Meaning |
| --- | --- |
| `oxideEnvironment` | The Oxide deployment ID the target deploys. Seeds, Etherplan scopes, mixers, salts, catalogs, the app manifest and the deployer's `TARGET_ENVIRONMENT` keep it. Each Oxide environment has one target. |
| `awsCliProfile` | The AWS CLI profile an operator uses for the target's account (`iac/oxide-periphery/README.md`). |
| `manifestCdnDomain` | The config CDN that serves the environment's app manifest, under `manifest/v<major>/<oxideEnvironment>/`. It is not derived from `domain`: `devnext` publishes on `cdn.dev.zk.money`. |
| `catalogPrefix` | The prefix of the environment's unit catalog in the records bucket. |
| `ciAllowedRefs` | The Git refs whose runs may deploy the target, the same refs its CI role trusts (`bash/shared/ci_ref_allowed.sh`). Required. |
| `chain` | The environment's L1 beside `l1ChainId`: its `genesisHash`, the Aztec `registryAddress` and the Registry's `registryCodeHash`. Every stage checks its RPC against them. |
| `bridgeSite` | The public site where Oxide publishes the environment's bridges file. |
| `sharedSeeds` | Required, `true` or `false`: whether a hashed unit ID reads the seed of its seed name (`src/lib/seed_name.ts`). The deploy workflow selects seeds by it and fails without it. |
| `allowUnprofitableRelayer` | Optional. Relayers may execute operations that pay less than their gas cost. The deployer and `iac/oxide-periphery/services.tf` read it. |
| `allowAccountsAdoption` | Optional. An accounts seed may adopt contracts that an earlier pipeline deployed. |
| `nightly` | Optional. Oxide's nightly plan for the environment: its `branch` and `features`. No wallet code reads it. |
| `l1ObserverTokenSymbols` | Optional. The tokens that get the observer's balance alarms, every token when absent. `iac/oxide-periphery/services.tf` reads it. |
| `globalMetricsEnabled` | Optional, `true` or `false`. The target's OTel collector also forwards metrics to the global Aztec collector (`https://otel.aztec-labs.com`); absent or `false`, the target is CloudWatch-only. Set it only once `<ssmPrefix>/oxide-periphery/<target>/secrets/global-otel-api-key` exists, because the collector doesn't start without that token. `iac/oxide-periphery/services.tf` reads it. |

Account-bootstrap identity (`iac/accounts/` itself) is deliberately absent: it mints these
roles, so it is not a target the tooling can act on. GitHub Actions resolves those roles from
repository or environment secrets; local runs use the ambient AWS credential chain.
