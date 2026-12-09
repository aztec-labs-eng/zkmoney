# @obsidion/l1-deployer

Deploys zk.money's half of the Oxide periphery: the Etherplan root of the app's L1 contracts, the records of its units, the app manifest, the resolver operator, the relayers and the L1 observer. Oxide keeps the bridge factory, the Portals, the slim bridge and the TEE fleet, and publishes each environment's bridges in its bridges file (ZKM-2240). This package reads that file and never deploys an Oxide contract.

The code is Oxide's deployer at c6806ecc: the app half that oxide#1678 deletes, and the generic modules that half calls. [COPIED.md](COPIED.md) lists every file with its Oxide path. Moved code stays as close to Oxide's text as the wallet allows, so it keeps Oxide's formatting ([.prettierrc](.prettierrc)).

## Layout

| Path | What |
| --- | --- |
| `etherplan/deployment/` | The root. It calls the moved modules with Oxide's call names and keys, so every logical ID, mixer and salt is the one Oxide's root gave, apart from the `nameCore`, `nameRow` and `forwardingRow` modules, which deploy one SIPA factory per SIPA type ([test_root_reuse](src/test/test_root_reuse.ts)) |
| `etherplan/modules/` | The moved modules. Their artifacts come from `@obsidion/l1-contracts` (`packages/l1-contracts/solidity/out`) |
| `etherplan/.backend/<environment>.json` | The region and the confirmations. The Etherplan table, bucket and KMS key are facts of the environment's deploy target (`iac/oxide-periphery/ssm-facts.tf`) |
| `environments/deployments/seeds/` | The account, feature, forwarding-table and name-core seeds, byte for byte from Oxide apart from the name-core seeds' deposit configs, and the fees seeds, which are zk.money's own ([fpc-funding.md](../../../internal-docs/oxide-periphery/fpc-funding.md#deployment)). Their units' catalog records hold their hashes. Each bridge whose gadgets zk.money deploys has two seeds of its own: its gadget settings in `bridge-gadgets/` (the withdrawal subsidy switch, the ETH/USD feed, the withdrawal fee and the withdrawal subsidies' pricing) and its ClaimFPC in `claim-fpcs/` (class ID, salt and password hash). Everything else about a bridge comes from Oxide's bridges file |
| `src/` | The commands (`src/cli.ts`), run as `node dist/cli.js <command>` after `pnpm build` |
| `bash/` | The Terraform, Etherplan and image stages that the workflows run. The images build from their recipes in `packages/backend/images.json` (`bash/lib/service_images.sh`) |

## Deploy targets

The deployer works in Oxide environments: seeds, Etherplan workspaces, mixers, salts, catalog and record prefixes, the app manifest's URL and the observer's `deployment.environment.name` keep the Oxide ID. Every AWS and GitHub resource is named after the wallet target that deploys the environment, whose `targets/<target>.json` names its Oxide environment and tier (`src/lib/targets.ts`, `bash/lib/targets.sh`). The workflows take the target and resolve the Oxide environment once, into `TARGET_ENVIRONMENT`:

| Target | Oxide environment | Tier |
| --- | --- | --- |
| `dev` | `v6-dev` | `dev` |
| `devnext` | `devnext` | `dev` |
| `staging` | `v6-staging` | `staging` |
| `prod` | `v6-prod` | `prod` |

Each target's `oxidePeriphery` holds its environment's settings: Oxide's profile, with zk.money's CDN, and with the account, region and L1 chain ID taken from the target's `awsAccountId`, `awsRegion` and `l1ChainId` ([`targets/README.md`](../../../targets/README.md), `src/lib/environment.ts`). The local chain has no target; `run_local_root` writes its profile beside its seeds.

The deployer reads the Etherplan backend and the records bucket from the target's facts, and plans the root with the state key `iac/envs/<target>/oxide-periphery/terraform.tfstate` in the tier's bucket (`iac/oxide-periphery/README.md`).

## Inputs

`iac/oxide-periphery/env.json` lists what the deployer reads for the environment, with Oxide's names; `iac/modules/oxide-periphery/{relayer,resolver}/env.json` list each relayer's and resolver's own. `load_aws_params` and `seed_aws_params` read and write them:

| Entry | Where |
| --- | --- |
| A variable | SSM String `/obsidion/<tier>/oxide-periphery/<target>/deploy/<NAME>` (`deploy/l2/<rollup version>/<NAME>` for an L2 value) |
| An environment secret | SSM SecureString at the same path, listed in `iac/secrets/manifest.json` |
| A fact | The root's output at `/obsidion/<tier>/facts/oxide-periphery/<target>/<fact>` |
| A relayer or resolver secret | Secrets Manager `zkmoney-<relayer\|resolver>-<target>-<unit ID>/<secret name>`, in the container that the unit's module creates |

## Workflows

Every workflow takes a deploy target, runs in the GitHub environment `oxide-periphery-<target>` with the role `github-actions-oxide-periphery-<target>` (`iac/accounts/<tier>/oxide_periphery_deploy_role.tf`), and shares one concurrency group per target with every other workflow that applies `iac/oxide-periphery`. The environment's required reviewers hold every run until that target's switch-over. `devnext` deploys from `next`.

| Workflow | What it does |
| --- | --- |
| `deploy-oxide-periphery.yml` | Plans and applies the root and publishes its records, brings up the resolver (steps 1 to 3 in one job), releases its gateway and points the operator entry at it, then composes the app deployment and, with `publication: manifest`, publishes the app manifest |
| `oxide-periphery-relayer.yml` | Releases one relayer: image, release, keys, start, verified record |
| `oxide-periphery-observer.yml` | Releases the L1 observer by image digest |
| `nightly-dev.yml` | Every night, plans the unit IDs of `dev` (`plan_nightly_ids`), then calls `deploy-oxide-periphery.yml`, which also takes `workflow_call`, and deploys the dev wallet ([nightly-dev.md](../../../internal-docs/oxide-periphery/nightly-dev.md)) |
| `release-oxide-relayer.yml` | Publishes the public `azteclabs/oxide-relayer` image on `relayer/vX.Y.Z` tags, from the `release` environment |

The environment secrets come from `iac/secrets/manifest.json` (`oxide-periphery/<target>/deploy/*`); `test_secrets_manifest` keeps that list equal to the root's `env.json`.

## Choices made when moving the code

- **One Terraform root.** Oxide ran each service from its own root and state. Here every service is a module of `iac/oxide-periphery`, so each stage plans that root with only its own release input and refuses a plan that changes another service (`bash/lib/periphery_root.sh`). The resolver's foundation and runtime are one module, and so are a relayer's. Their outputs keep Oxide's names, nested under `resolver`, `relayers` and `l1_observer`; the stages unnest them into Oxide's output shape.
- **The root owns the resolver gateway's capacity and domains** (`iac/oxide-periphery/services.tf`). The targets drop Oxide's `resolverGateway`, and the operator stage no longer passes capacity, zone or domains.
- **The app manifest** goes to the tier's config CDN, `https://cdn.<zone>/manifest/v<major>/<environment>/` (the target's `oxidePeriphery.manifestCdnDomain`). The deployer starts the manifest of an environment that has none. v6-dev, v6-staging and v6-prod started from a copy of Oxide's last files, made at their switch-overs.
- **Pinned artifacts.** The resolver circuit's hashes come from `packages/contracts/pinned/pins.json`, whose SHA-256 values are those of Oxide's pinned files, and the Broadcaster artifact from what `@obsidion/contracts` extracts.
- **Images** are built from the wallet's checkout with the recipes in `packages/backend/images.json` (one Dockerfile, one stage per service), without Oxide's registry cache, pushed under `git-<commit>`, and released by digest.
- **Deposit configs.** The config of each row's deposit subsidy is the row's entry in the name-core seed's `depositConfigs`, not the `policies.deposits` of its bridge seed, which Oxide owns and which its seeds from after the split lack. A `maxSubsidyPerOperation` of `"0"` pays nothing, and the subsidy check skips the row (`packages/l1-contracts/solidity/subsidy-check`).
- **Bridges without an FPC funder.** A bridge without a ClaimFPC seed in `claim-fpcs/` deploys no FPC funder, its record and the manifest omit `fpcFunder`, `fpcBeneficiary` and `fpcBeneficiarySalt`, and its withdrawal executors still pay the jar of the fees. A forwarding table's beneficiary row needs a bridge with a funder.
- **Bridge gadget settings.** zk.money's `bridge-gadgets/` seeds hold the settings of each bridge's withdrawal executors and subsidies, which started as a copy of the values in Oxide's bridge seeds. The root takes everything else about a bridge from the bridges file that the run pins by SHA-256: the underlying token, the Portal, the L2 token, the transaction cap (the L2 token's `maxNoteAmount`) and the L2. A run names no bridge factory. A bridge with the withdrawal subsidy off gets zero withdrawal pricing and no deposit subsidy. The Portal's rate and global limit are immutables that its code hash fixes; name-core reads the global limit of the fee token's Portal on chain.
- **Oxide's seed in a bridge record.** Some bridge records, v6-dev's and v6-staging's among them, republished Oxide's deployment seed of the bridge under `deployments/seeds/bridges/<id>/`, and it is one of their fixed values. Each later revision of such a bridge keeps it, so the bridge keeps its ID (`src/bridge/bridge_receipt.ts`). No other bridge has one, and nothing reads it.
- **Not moved:** the bridge factory, Portal and TEE fleet, Oxide's nightly code, the legacy backfills, Oxide's `build_*` commands (`@obsidion/l1-contracts` builds the contracts), and the scripts that prepared Oxide's yarn workspace for an image build.

## Relay

The `relay` feature (`etherplan/modules/features/relay`) makes a deployment use [aztec-relay](../../../vendor/aztec-relay/SPEC.md) for the wallet's L1 calls. It is opt-in: an environment has it when a `features/` seed of the project `relay` exists and the `deploy-oxide-periphery.yml` run lists the feature, as `features: relay`. `seeds/dev/features/relay-example.json` is the template.

aztec-relay's tooling deploys the relay's own contracts, and zk.money's L2 deployer deploys the RelaySponsor ([its README](../l2-contracts-deployer/README.md#relay-sponsor)). The seed names them:

| Variable | What |
| --- | --- |
| `relayVaultAddress`, `relayVaultCodeHash` | The L1 RelayVault and its runtime code hash (`cast codehash`) |
| `relayExecutorAddress`, `relayExecutorCodeHash` | The L1 RelayExecutor and its runtime code hash |
| `relayLedger` | The L2 RelayLedger |
| `relaySponsor` | The L2 RelaySponsor, from `pnpm run:deploy --plan` of the L2 deployer |

The root deploys one stateless `RelayWithdrawalAdapter` with the feature's CREATE2 salt, and checks that the vault's `LEDGER` and `EXECUTOR` are the seed's. The feature binds no bridge. Its record is a feature record like any other.

The composer publishes the feature twice in the entry: under `features`, as every feature, and as the top-level `relay` section that the wallet reads (`parseRelay` in `@obsidion/core/oxide`):

```json
"relay": { "ledger": "0x<L2>", "sponsor": "0x<L2>", "vault": "0x<L1>", "executor": "0x<L1>", "exitAdapter": "0x<L1>" }
```

An entry without a relay feature has no `relay`, and its wallet keeps broadcasting through the Broadcaster. A seed that changes the ledger, the sponsor, the vault or the executor is a new revision of the feature, and the next composed entry names the new ones. Removing `relay` from an entry is a deleted value, which the publisher reports like any other.

## A local root

`run_local_root` deploys this root on the L1 of a local Aztec network, for the bridges that Oxide's `run_local_bridges` deployed there (`vendor/oxide/deployer/docs/local-bridges.md`). It uses no AWS account, catalog or Etherplan backend, and the first Anvil account deploys and owns everything, as in Oxide's local run:

```sh
aztec start --local-network
# In vendor/oxide/deployer, or an Oxide checkout at the vendor pin:
corepack yarn deploy run_local_bridges dist/local-bridges dai usdc
# Here, after pnpm build:
node dist/cli.js run_local_root out/local-root <oxide>/dist/local-bridges/local-bridges.json
```

`ETH_RPC_URL` and `AZTEC_NODE_URL` default to `http://127.0.0.1:8545` and `http://127.0.0.1:8080`. The command checks that the node, the L1 and `local-bridges.json` agree on the chain and the rollup version. It writes the `local` environment it derived (a profile, a forwarding table that lists every bridge, and a name core paid in `dai`, else the first bridge), `root.ethpvars`, and `local-root.json`: the chain, the owner, the price feed, and the addresses of each bridge's gadgets, the channel, the accounts, the forwarding table and the name core. The Etherplan workspace and unit IDs carry a tag of the bridges file and the chain's genesis, so a second run on the same chain deploys nothing, and a new chain or new bridges get a new set. Do not delete `etherplan/deployment/.etherplan/local-<tag>` while its chain runs: Etherplan's signer registry in `~/.etherplan/local-signers` still names that workspace's journal, and later applies stop.

The name core takes v6-dev's terms and the first Anvil account is the NameRegistry's domain owner, unless the options override them:

| Option | What it sets |
| --- | --- |
| `--registration-fee WEI` | The controller's `REGISTRATION_FEE`, in the fee token's base units |
| `--registration-min WEI` | The controller's `REGISTRATION_MIN`, the least a deposit holds beyond the fee |
| `--domain-owner ADDRESS` | The NameRegistry's domain owner, whose signed terms the controller takes instead of its own |

The controller holds one schedule. Other schedules, such as the account service's earned-tag terms, are terms that the domain owner signs per registration. A local seed may set a minimum at or below the fee, as the account service's schedules do, because the controller only requires a deposit of at least the minimum plus the fee. The checked-in seeds keep requiring a minimum above the fee. Overrides change the tag, so each set gets its own units and workspace.

## Tests

```sh
pnpm --filter @obsidion/l1-deployer test
```

They are Oxide's tests of the moved code, run against `v6-staging`, whose settings match those of Oxide's `dev` profile that they used. `test_root_reuse` loads this root and `vendor/oxide`'s slim root with the inputs in `src/test/fixtures/root-inputs.json`, and checks that together they hold every resource of Oxide's root at c6806ecc (`src/test/fixtures/oxide-c6806ecc-root.json`) under the same logical ID, salt and arguments. It leaves out the `nameCore`, `nameRow` and `forwardingRow` modules, which Oxide temp-main f7496754 redesigned around one SIPA factory per SIPA type.
