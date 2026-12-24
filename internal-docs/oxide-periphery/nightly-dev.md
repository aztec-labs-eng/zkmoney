# Scheduled dev and staging deployments

`scheduled-deploy.yml` deploys zk.money's Oxide periphery and the wallet to one target from `main`, with no operator. Two workflows call it, on a schedule or a dispatch from `main`:

| Workflow | Target | Schedule |
| --- | --- | --- |
| `nightly-dev.yml`, `Nightly dev deploy` | `dev` | Every night at 03:00 UTC |
| `weekly-staging.yml`, `Weekly staging deploy` | `staging` | Every Monday at 03:00 UTC |

Each run follows whatever deployment Oxide last published for its target, so a new Oxide deployment needs no zk.money change. Oxide deploys v6-dev at 01:00 UTC, so a failed Oxide night does not stop dev's run. Oxide deploys v6-staging by hand.

## What one night does

1. **Plan.** `plan_nightly_ids` (`packages/tooling/l1-deployer/src/nightly/plan_nightly_ids.ts`) chooses every unit ID and writes them, with the commit of the run, to the step summary and the `nightly-<target>-plan-<run>` artifact. `Release Prod` can ship the commit that staging ran.
2. **Periphery.** `deploy-oxide-periphery.yml` deploys the root, the resolver and its operator, composes the app deployment and publishes the app manifest (`publication: manifest`).
3. **Wallet.** `deploy-new-version.yml` deploys every layer of the target, with the environment app manifest (`https://cdn.dev.zk.money/manifest/v6/v6-dev/releases.json` for dev) and the planned Portal as `OXIDE_PORTAL`.

Each step runs only after the one before succeeds. A failed scheduled run posts its target, commit and run link to #obsidion-ci. A run from `main` that succeeds, scheduled or dispatched, posts to #obsidion-ci the PRs from the commit of the workflow's previous successful run on `main` to its own, as the Obsidion CI bot (`.github/scripts/deploy-digest.mjs`). A run with no new commits posts nothing.

## What the plan reads

- `oxidePeriphery.nightly` in `targets/<target>.json`: the feature keys of the app.
- Oxide's `bridges/current.json` and bridges file under the target's `bridgeSite`: Oxide's deployment, its bridge IDs, tokens and Portals, its L2 and its Portal owner.
- The target's shared seeds (`v6-dev` or `v6-staging`): the rows of the name-core seed are the bridges of the run, and the feature, fees, relay and forwarding-table seeds.
- `NAME_OWNER`, `DOMAIN_OWNER` and `RESOLVER_OPERATOR` from SSM.
- The current app deployment: the one that `manifest/v6/<environment>/apps/current.json` in the config-service bucket names, and the records of its name-core and forwarding table. A missing file means there is none.
- The build's OperationExecutor, ForwardingTable and Broadcaster artifacts.

## How the plan chooses the IDs

Oxide's deployment and bridge IDs are given. Every zk.money unit's ID is `<seed>-<the first 8 hex characters of the SHA-256 of its fixed inputs>`:

| Unit | Fixed inputs |
| --- | --- |
| `chn` | The L1, the L2, the OperationExecutor's initcode and the Broadcaster's class ID |
| `fea-<key>` | The L1, the L2, the project, and the bridge of each role |
| `acc` | The L1, the name owner, the domain owner, and the accounts seed when it adopts contracts |
| `nc` | Its accounts and the name owner |
| `rop` | Its accounts and the operator |
| `fee` | The L1, the L2, the Portal owner, the ClaimFPC's seed, the fee asset, the converter, the relay vault, and each funder's pool terms other than the minimum |
| `ftb` | The name owner, the L2, the beneficiary row, the table's initcode, the rows, and the table it replaces |
| `dep` | Its accounts, its bridges and features, and the deployment it replaces |

Two units can keep their current ID:

- The forwarding table stays while it has the night's name owner, L2 and beneficiary row, this build's initcode gives its address, and the night only appends to it: a token it lists keeps its Portal, and while name-core keeps its ID, a SIPA factory it lists keeps its fees.
- The app deployment stays while its accounts stay and it only gains bridges and features.

A replacement's digest covers the ID it replaces, so a later night never returns to an earlier ID. A failed night changes no ID: the next night reads the same current deployment and plans the same IDs.

The wallet pins the Portal of the first bridge key of the app, in sorted order. Oxide's deployment may list bridges that the app does not serve, such as staging's `aztec`.

## Rotating IDs

Every contract of the Etherplan root takes its salt from its unit's mixer, and the root keys each instance by its role, not its ID. A new unit ID therefore replaces that role's contracts in the target's one state.

A new `dep` on Portals that an earlier deployment lists leaves two entries on one Portal in the environment manifest, and the wallet selects the first. Delete the earlier entry by hand.

## When a run fails

1. Open the failed run in the Actions tab. The plan's step summary names the IDs and the deployment they replace.
2. A failure in a called workflow is a failure of that workflow: fix it as for a manual run, then dispatch `Nightly dev deploy` or `Weekly staging deploy` on `main`, or wait for the next scheduled run. The rerun plans the same IDs and continues from the records that the failed run wrote.
3. An error that a value is fixed for the ID of a zk.money unit means the plan missed a fixed input. Add it to `plan_nightly_ids` and its tests.

## Set up

- The `oxide-periphery-<target>` and `<target>` GitHub environments allow `main`.
- The target's config store is bootstrapped once: dispatch `Deploy zkMoney` for the target with `bootstrap_generation` and `no_previous_generation` after clearing `profiles/v6/` and `artifacts/v6/` ([Delivery](../architecture/delivery.md)).
