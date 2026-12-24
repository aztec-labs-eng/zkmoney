# targets/ — non-secret deployment-target metadata

One JSON file per deploy target. `@obsidion/deployctl` reads `dev`, `staging` and `prod`. The Oxide periphery's Terraform root, its deployer and its workflows read every target with an `oxidePeriphery` entry, `devnext` included. Playground deployments derive their identity from the deployment name; see the [runbook](../internal-docs/named-deployments.md). Everything here is public-by-nature identity metadata — account IDs, region, chain, and SSM prefixes. Secrets never live here; they stay in SSM/Secrets Manager and are resolved at the consumption point.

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
| `claimFpcNamePortalRecipient` | The L2 address that the NamePortal's attestations name, which the target's ClaimFPC accepts at its registration gate. Every ClaimFPC of the target takes the same address, so one attestation admits an account to each, and an account that registered against an earlier ClaimFPC subscribes without a new L1 message. It is part of the config that the ClaimFPC's address commits to, and it has no default: the contracts deploy fails without it. The ClaimFPC seeds of the periphery deploy (`packages/tooling/l1-deployer/environments/deployments/seeds/<environment>/claim-fpcs/`, and `claimFpc` in the fees seed) hold the same value, and a contracts deploy with another one stops because the L1 funders pay another ClaimFPC. A new value is a new ClaimFPC: change it here and in the seeds, then run the periphery deploy before the contracts deploy. |
| `claimFpcMigrationClaimDeadline` | The latest NameClaim deadline that the target's ClaimFPC admits to its migration rail: an L1 timestamp in seconds, as a decimal string. An account whose claim has a later deadline is not of the previous generation and gets no migration allowance. It is part of the ClaimFPC's config and of its seeds, as `claimFpcNamePortalRecipient` is. |
| `shared`       | The profile's `shared` block apart from `l1ChainId`: the XMTP environment (`xmtpEnv`) and the rollup version the profile is scoped to (`rollupVersion`). The Oxide periphery takes its rollup from the bridge factory seed it deploys, never from here. |
| `assets`       | Optional. The assets the wallet holds beside DAI, each `{symbol, portal}` with its portal in the tier's oxide manifest. The deploy's profile lists DAI at its pinned deployment, then these, each pinned to the cut its manifest entry names. |
| `portals`      | Optional. The profile version's `portals`: `main`, the portals Main may sit on, `savings`, each `{id, portal, base, conversion}`, and `invest`, each investing asset's `{id, portal, price}`, where `price` is `{kind: "defillama", coin}` and `coin` is DefiLlama's id of the token, such as `ethereum:0xC02a…`, plus an optional `market`, `{kind: "coinmarketcap", id}` with CoinMarketCap's id of the coin, such as `1027` for ETH, where Invest reads its market cap, volume and supply. Every portal and base must be a bridge of the deployment the deploy pins, or the compose fails. Moves record a savings `id`, so it never changes, and its entry stays while anyone may hold its shares. |
| `holdings`     | Optional. The profile version's `holdings`, in the order the wallet shows them. Each must be a holding of the pinned deployment. |
| `holdingCopy`  | Optional. The profile version's `holdingCopy`: each holding's words, written as they show. Every holding in `holdings` must have words here, or the compose fails: the wallet takes no move into a holding without words. |
| `invest`       | Optional. The profile version's `invest`: the investing assets the wallet shows, in order, each a `portals.invest` id whose portal the pinned deployment has. Never listed in `holdings`. |
| `investCopy`   | Optional. The profile version's `investCopy`: each investing asset's words. Every asset `invest` lists must have words here, or the compose fails. |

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
| `allowAccountsAdoption` | Optional. An accounts seed may adopt contracts that an earlier pipeline deployed. |
| `relayerFunding` | Optional, `{ "minimumWei", "targetWei" }` as decimal strings. A relayer release funds the ETH of the relayer's L1 key and, with a prover node, of the prover node's publisher key: it tops each key up to `targetWei` from the operations funder when the key holds less than `minimumWei`, 0.05 and 0.1 ETH when absent. `iac/modules/oxide-periphery/relayer/release/deploy.sh` reads it. |
| `nightly` | Optional. The target's scheduled deployment (`scheduled-deploy.yml`): the `features` of its app. `plan_nightly_ids` reads it and requires `sharedSeeds` ([nightly-dev.md](../internal-docs/oxide-periphery/nightly-dev.md)). |
| `l1ObserverTokenSymbols` | Optional. The tokens that get the observer's balance alarms, every token when absent. `iac/oxide-periphery/services.tf` reads it. |
| `globalMetricsEnabled` | Optional, `true` or `false`. The target's OTel collector also forwards metrics to the global Aztec collector (`https://otel.aztec-labs.com`); absent or `false`, the target is CloudWatch-only. Set it only once `<ssmPrefix>/oxide-periphery/<target>/secrets/global-otel-api-key` exists, because the collector doesn't start without that token. `iac/oxide-periphery/services.tf` reads it. |

Account-bootstrap identity (`iac/accounts/` itself) is deliberately absent: it mints these
roles, so it is not a target the tooling can act on. GitHub Actions resolves those roles from
repository or environment secrets; local runs use the ambient AWS credential chain.
