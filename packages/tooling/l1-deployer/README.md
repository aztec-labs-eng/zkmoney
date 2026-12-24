# @obsidion/l1-deployer

Deploys zk.money's half of the Oxide periphery: the Etherplan root of the app's L1 contracts, the records of its units, the app manifest, the resolver operator and the L1 observer. Oxide keeps the bridge factory, the Portals, the slim bridge and the TEE fleet, and publishes each environment's bridges in its bridges file (ZKM-2240). This package reads that file and never deploys an Oxide contract. The release of aztec-relay's relayer is `iac/modules/oxide-periphery/relayer/release/deploy.sh`, which plans through `bash/lib/periphery_root.sh` and calls `load_aws_params`, `seed_aws_params` and `fund_l1_key`.

The code is Oxide's deployer at c6806ecc: the app half that oxide#1678 deletes, and the generic modules that half calls. [COPIED.md](COPIED.md) lists every file with its Oxide path. Moved code stays as close to Oxide's text as the wallet allows, so it keeps Oxide's formatting ([.prettierrc](.prettierrc)).

## Layout

| Path | What |
| --- | --- |
| `etherplan/deployment/` | The root. It calls the moved modules with Oxide's call names and keys, so every logical ID, mixer and salt is the one Oxide's root gave, apart from the `nameCore` and `forwardingRow` modules, which deploy one SIPA factory per SIPA type ([test_root_reuse](src/test/test_root_reuse.ts)) |
| `etherplan/modules/` | The moved modules. Their artifacts come from `@obsidion/l1-contracts` (`packages/l1-contracts/solidity/out`) |
| `etherplan/.backend/<environment>.json` | The region and the confirmations. The Etherplan table, bucket and KMS key are facts of the environment's deploy target (`iac/oxide-periphery/ssm-facts.tf`) |
| `environments/deployments/seeds/` | The account, feature, forwarding-table and name-core seeds, from Oxide ([COPIED.md](COPIED.md)), and the fees seeds, which are zk.money's own ([fpc-funding.md](../../../internal-docs/oxide-periphery/fpc-funding.md#deployment)). Each fees seed has a relay seed of the same name in `relays/`: aztec-relay's vault, executor and `OxideWithdrawer` with their code hashes, and its ledger's L2 address ([fpc-funding.md](../../../internal-docs/oxide-periphery/fpc-funding.md#the-relay-deployment)). Their units' catalog records hold their hashes. A name-core seed lists the fees of each forwarding-table row with a `sweepTip` of 0, because aztec-relay's vault pays the caller of a sweep. Each bridge whose gadgets zk.money deploys has two seeds of its own: its gadget settings in `bridge-gadgets/` (the ETH/USD feed) and its ClaimFPC in `claim-fpcs/` (class ID, salt, and the part of its config that no contract of the root gives: the domain owner's public key, the NamePortal's L2 recipient and the migration deadline). Everything else about a bridge comes from Oxide's bridges file |
| `src/` | The commands (`src/cli.ts`), run as `node dist/cli.js <command>` after the root's `pnpm build:l1-deployer` |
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

Periphery deploy jobs use the role `github-actions-oxide-periphery-<target>` and share one concurrency group per target with other jobs that apply `iac/oxide-periphery`. Production periphery releases run in `periphery-production` from tags approved in **Release Prod**. The standalone production observer and other targets use `oxide-periphery-<target>`, where required reviewers hold deploy jobs until switch-over. `devnext` deploys from `next`.

| Workflow | What it does |
| --- | --- |
| `deploy-oxide-periphery.yml` | Plans and applies the root and publishes its records, brings up the resolver (steps 1 to 3 in one job), releases its gateway and points the operator entry at it, then composes the app deployment and, with `publication: manifest`, publishes the app manifest |
| `oxide-periphery-relayer.yml` | Releases one aztec-relay relayer with `iac/modules/oxide-periphery/relayer/release/deploy.sh`: builds its image from the pinned `vendor/aztec-relay`, applies the relayer and its prover node, seeds and funds their keys, and starts them |
| `oxide-periphery-observer.yml` | Releases the L1 observer by image digest |
| `scheduled-deploy.yml` | Plans the unit IDs of a target (`plan_nightly_ids`), then calls `deploy-oxide-periphery.yml`, which also takes `workflow_call`, and deploys the target's wallet. `nightly-dev.yml` runs it for `dev` every night and `weekly-staging.yml` for `staging` every Monday ([nightly-dev.md](../../../internal-docs/oxide-periphery/nightly-dev.md)) |

The environment secrets come from `iac/secrets/manifest.json` (`oxide-periphery/<target>/deploy/*`); `test_secrets_manifest` keeps that list equal to the root's `env.json`.

## Choices made when moving the code

- **One Terraform root.** Oxide ran each service from its own root and state. Here every service is a module of `iac/oxide-periphery`, so each stage plans that root with only its own release input and refuses a plan that changes another service (`bash/lib/periphery_root.sh`). The resolver's foundation and runtime are one module. Its outputs and the observer's keep Oxide's names, nested under `resolver` and `l1_observer`; the stages unnest them into Oxide's output shape.
- **The root owns the resolver gateway's capacity and domains** (`iac/oxide-periphery/services.tf`). The targets drop Oxide's `resolverGateway`, and the operator stage no longer passes capacity, zone or domains.
- **The app manifest** goes to the tier's config CDN, `https://cdn.<zone>/manifest/v<major>/<environment>/` (the target's `oxidePeriphery.manifestCdnDomain`). The deployer starts the manifest of an environment that has none. v6-dev, v6-staging and v6-prod started from a copy of Oxide's last files, made at their switch-overs.
- **Pinned artifacts.** The resolver circuit's hashes come from `packages/contracts/pinned/pins.json`, whose SHA-256 values are those of Oxide's pinned files, and the Broadcaster artifact from what `@obsidion/contracts` extracts.
- **Images** are built from the wallet's checkout with the recipes in `packages/backend/images.json` (one Dockerfile, one stage per service), without Oxide's registry cache, pushed under `git-<commit>`, and released by digest.
- **Bridges without an FPC funder.** A bridge without a ClaimFPC seed in `claim-fpcs/` deploys no FPC funder, its record and the manifest omit `fpcFunder`, `fpcBeneficiary` and `fpcBeneficiarySalt`.
- **The ClaimFPC's address.** It commits to a config that names contracts of the root: the `NameRegistry`, the account factory and its implementation, the `NamePortal`, the registration SIPA factory and aztec-relay's ledger. The FPC funders pay that address. So `prepare_root_bindings` resolves the root without it, takes those contracts' addresses, and `prepare_root_inputs` derives the ClaimFPC from them and stops if the root would deploy them elsewhere. `@obsidion/sdk/claim-fpc` builds the config here and in zk.money's L2 deploy. A new value of any of these inputs moves the ClaimFPC, and the root appends new funders for it.
- **A new forwarding table's first beneficiary is its owner**, and the same run sets the jar before the table gets a row. The registration SIPA factory pins the table, so the table cannot start with an FPC funder, whose address depends on the ClaimFPC's.
- **Bridge gadget settings.** zk.money's `bridge-gadgets/` seeds hold the price feed of each bridge's FPC funder, which started as a copy of the value in Oxide's bridge seeds. The root takes everything else about a bridge from the bridges file that the run pins by SHA-256: the underlying token, the Portal, the L2 token, the transaction cap (the L2 token's `maxNoteAmount`) and the L2. A run names no bridge factory. The Portal's rate and global limit are immutables that its code hash fixes; name-core reads the global limit of the fee token's Portal on chain.
- **Oxide's seed in a bridge record.** Some bridge records, v6-dev's and v6-staging's among them, republished Oxide's deployment seed of the bridge under `deployments/seeds/bridges/<id>/`, and it is one of their fixed values. Each later revision of such a bridge keeps it, so the bridge keeps its ID (`src/bridge/bridge_receipt.ts`). No other bridge has one, and nothing reads it.
- **Not moved:** the bridge factory, Portal and TEE fleet, Oxide's nightly code, the legacy backfills, Oxide's `build_*` commands (`@obsidion/l1-contracts` builds the contracts), the scripts that prepared Oxide's yarn workspace for an image build, and the stages, commands and records of Oxide's relayer: zk.money runs aztec-relay's relayer ([its module](../../../iac/modules/oxide-periphery/relayer/README.md)).

## A local root

`run_local_root` deploys this root on the L1 of a local Aztec network, for the bridges that Oxide's `run_local_bridges` deployed there (`vendor/oxide/deployer/docs/local-bridges.md`) and the aztec-relay contracts that a relay seed names. It uses no AWS account, catalog or Etherplan backend, and the first Anvil account deploys and owns everything, as in Oxide's local run:

```sh
aztec start --local-network
# In vendor/oxide/deployer, or an Oxide checkout at the vendor pin:
corepack yarn deploy run_local_bridges dist/local-bridges dai usdc
# Here, after pnpm build:l1-deployer at the repository root:
node dist/cli.js run_local_root out/local-root <oxide>/dist/local-bridges/local-bridges.json <local-relay.json> <local-claim-fpc.json>
```

`<local-relay.json>` is a relay seed in the shape of `environments/deployments/seeds/<environment>/relays/<id>.json`: the `RelayVault`, the `RelayExecutor` and the `OxideWithdrawer` that the caller deployed on the local L1, each with its address and code hash, and the L2 address of the `RelayLedger`. The root verifies the three contracts, and that the vault names that executor, that ledger and the local rollup. The run does not read the ledger, so the caller can deploy it on the L2 afterward. Each funder of the local fees can pull 100,000 AZTEC a day, above a minimum of 1,000, and has a reserve of 100,000. The FPC funder is appended first, so the relay funder pulls only from the pool balance above 100,000 AZTEC.

`<local-claim-fpc.json>` is a ClaimFPC seed in the shape of `environments/deployments/seeds/<environment>/claim-fpcs/<id>.json`, with the class that this checkout pins. The holder of its `domainOwnerPubKey` is the `NameRegistry`'s domain owner. Both funders pay the ClaimFPC that the seed gives, which the caller deploys on the L2 afterward.

`ETH_RPC_URL` and `AZTEC_NODE_URL` default to `http://127.0.0.1:8545` and `http://127.0.0.1:8080`. The command checks that the node, the L1 and `local-bridges.json` agree on the chain and the rollup version. It writes the `local` environment it derived (a profile, a forwarding table that lists every bridge, and a name core paid in `dai`, else the first bridge), `root.ethpvars`, and `local-root.json`: the chain, the owner, the price feed, and the addresses of each bridge's gadgets, the channel, the accounts, the forwarding table, the name core and the fees, whose `relayFunderFeePool` is the manifest's `relayFunder`, and the ClaimFPC's L2 address and salt. The Etherplan workspace and unit IDs carry a tag of the bridges file, the chain's genesis and the two seeds, so a second run on the same chain deploys nothing, and a new chain, new bridges, another relay deployment or another ClaimFPC get a new set. Do not delete `etherplan/deployment/.etherplan/local-<tag>` while its chain runs: Etherplan's signer registry in `~/.etherplan/local-signers` still names that workspace's journal, and later applies stop.

The name core takes v6-dev's terms, unless the options override them:

| Option | What it sets |
| --- | --- |
| `--registration-fee WEI` | The controller's `REGISTRATION_FEE`, in the fee token's base units |
| `--registration-min WEI` | The controller's `REGISTRATION_MIN`, the least a deposit holds beyond the fee |

The controller holds one schedule. Other schedules, such as the account service's earned-tag terms, are terms that the domain owner signs per registration. A local seed may set a minimum at or below the fee, as the account service's schedules do, because the controller only requires a deposit of at least the minimum plus the fee. The checked-in seeds keep requiring a minimum above the fee. Overrides change the tag, so each set gets its own units and workspace.

## Tests

```sh
pnpm --filter @obsidion/l1-deployer test
```

They are Oxide's tests of the moved code, run against `v6-staging`, whose settings match those of Oxide's `dev` profile that they used. `test_root_reuse` loads this root and `vendor/oxide`'s slim root with the inputs in `src/test/fixtures/root-inputs.json`, and checks that together they hold every resource of Oxide's root at c6806ecc (`src/test/fixtures/oxide-c6806ecc-root.json`) under the same logical ID, salt and arguments. It leaves out the modules that deploy and list the SIPA factories, which Oxide temp-main f7496754 redesigned around one SIPA factory per SIPA type, and the plain and stablecoin withdrawal executors, the bridges' withdrawal subsidies and the swap, Across, CCTP and Sky escrow features, which neither root has.
