# @obsidion/l1-deployer

Deploys zk.money's half of the Oxide periphery: the Etherplan root of the app's L1 contracts, the records of its units, the app manifest, the resolver operator, the relayers and the L1 observer. Oxide keeps the bridge factory, the Portals, the slim bridge and the TEE fleet, and publishes each environment's bridges in its bridges file (ZKM-2240). This package reads that file and never deploys an Oxide contract.

The code is Oxide's deployer at c6806ecc: the app half that oxide#1678 deletes, and the generic modules that half calls. [COPIED.md](COPIED.md) lists every file with its Oxide path. Moved code stays as close to Oxide's text as the wallet allows, so it keeps Oxide's formatting ([.prettierrc](.prettierrc)).

## Layout

| Path | What |
| --- | --- |
| `etherplan/deployment/` | The root. It calls the moved modules with Oxide's call names and keys, so every logical ID, mixer and salt is the one Oxide's root gave, apart from the `nameCore`, `nameRow` and `forwardingRow` modules, which deploy one SIPA factory per SIPA type ([test_root_reuse](src/test/test_root_reuse.ts)) |
| `etherplan/modules/` | The moved modules. Their artifacts come from `@obsidion/l1-contracts` (`packages/l1-contracts/solidity/out`) |
| `etherplan/.backend/<environment>.json` | The region and the confirmations. The Etherplan table, bucket and KMS key are facts of the environment's deploy target (`iac/oxide-periphery/ssm-facts.tf`) |
| `environments/deployments/seeds/` | The account, feature, forwarding-table and name-core seeds, byte for byte from Oxide apart from the name-core seeds' deposit configs, and the fees seeds, which are zk.money's own ([fpc-funding.md](../../../internal-docs/oxide-periphery/fpc-funding.md#deployment)). Their units' catalog records hold their hashes. Bridge seeds stay in `vendor/oxide`, apart from their `claimFpc` section: each bridge's ClaimFPC (class ID, salt and password hash, nothing else) is zk.money's, in `claim-fpcs/`, and the root ignores the section that Oxide's older seeds still carry |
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

### Playground contract root

Set `TARGET_ENVIRONMENT=plyg-<name>` and `PERIPHERY_RESOLVED_TARGET` to the run's resolved target. `prepare_playground_root OUTPUT_DIR RELEASES_BUCKET` uses the pinned source and the [shared zk.money recipe](environments/deployments/seeds/playground/zk-money.json) to write `selection.json` and `inputs.json`. The recipe gives each playground its own contract IDs and takes the ClaimFPC commitment and the public NAME_OWNER and DOMAIN_OWNER addresses from the exact scope in `PLAYGROUND_PLAN_INPUTS`. See the [playground preparation setup](../../../iac/playground/README.md#deploy-playground). Keep the same scoped records, commitment, owners, and recovery state on reruns. `inputs.json` carries `claimFpc.fpcBeneficiary` and `claimFpc.fpcBeneficiarySalt`; the wallet L2 deployer uses that pair and the matching password from its protected deploy storage.

`plan_playground_root OUTPUT_DIR RELEASES_BUCKET` prepares and checks a dry plan using public signer addresses only. It refuses to resume an unfinished plan. The [source approval](../../../targets/playground-sources/global-dev.json) lists each approved deployment's factory, owner, and Portal caps. The root can read Oxide contracts but cannot write to them. Its only shared-factory call creates the scoped fee jar with the pinned factory and exact recipe arguments. Both general apply commands refuse playgrounds.

Dry plan outputs and the ordinary backend are not authorization to apply. The future protected job must independently resolve the source and rebuild the plan from pinned, reviewed code and dependencies in its own workspace. Keep the source owner keystore, journal, and signer locks beyond the playground administrator role's reach. Use Etherplan's named signer provider, hold concurrency by Portal owner through apply, and rehearse recovery on the authorized Sepolia source before enabling broadcast.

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
| `release-oxide-relayer.yml` | Publishes the public `azteclabs/oxide-relayer` image on `relayer/vX.Y.Z` tags, from the `release` environment |

The environment secrets come from `iac/secrets/manifest.json` (`oxide-periphery/<target>/deploy/*`); `test_secrets_manifest` keeps that list equal to the root's `env.json`.

## Choices made when moving the code

- **One Terraform root.** Oxide ran each service from its own root and state. Here every service is a module of `iac/oxide-periphery`, so each stage plans that root with only its own release input and refuses a plan that changes another service (`bash/lib/periphery_root.sh`). The resolver's foundation and runtime are one module, and so are a relayer's. Their outputs keep Oxide's names, nested under `resolver`, `relayers` and `l1_observer`; the stages unnest them into Oxide's output shape.
- **The root owns the resolver gateway's capacity and domains** (`iac/oxide-periphery/services.tf`). The targets drop Oxide's `resolverGateway`, and the operator stage no longer passes capacity, zone or domains.
- **The app manifest** goes to the tier's config CDN, `https://cdn.<zone>/manifest/v<major>/<environment>/` (the target's `oxidePeriphery.manifestCdnDomain`). The deployer starts the manifest of an environment that has none. v6-dev, v6-staging and v6-prod started from a copy of Oxide's last files, made at their switch-overs.
- **Pinned artifacts.** The resolver circuit's hashes come from `packages/contracts/pinned/pins.json`, whose SHA-256 values are those of Oxide's pinned files, and the Broadcaster artifact from what `@obsidion/contracts` extracts.
- **Images** are built from the wallet's checkout with the recipes in `packages/backend/images.json` (one Dockerfile, one stage per service), without Oxide's registry cache, pushed under `git-<commit>`, and released by digest.
- **Deposit configs.** The config of each row's deposit subsidy is the row's entry in the name-core seed's `depositConfigs`, not the `policies.deposits` of its bridge seed, which Oxide owns and which its seeds from after the split lack. A `maxSubsidyPerOperation` of `"0"` pays nothing, and the subsidy check skips the row (`packages/l1-contracts/solidity/subsidy-check`).
- **Bridges without an FPC funder.** A bridge without a ClaimFPC seed in `claim-fpcs/` deploys no FPC funder, its record and the manifest omit `fpcFunder`, `fpcBeneficiary` and `fpcBeneficiarySalt`, and its withdrawal executors still pay the jar of the fees. A forwarding table's beneficiary row needs a bridge with a funder. A pricing field that a bridge seed leaves out is `"0"`, so that subsidy pays nothing, unless the seed turns the withdrawal subsidy on: then it must give every pricing field.
- **Not moved:** the bridge factory, Portal, TEE fleet and nightly code, the legacy backfills, Oxide's `build_*` commands (`@obsidion/l1-contracts` builds the contracts), and the scripts that prepared Oxide's yarn workspace for an image build.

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
