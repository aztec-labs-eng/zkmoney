# Nightly dev deployment

`nightly-dev.yml` deploys zk.money's Oxide periphery and the wallet to the `dev` target every night at 03:00 UTC, with no operator. It runs from `main` only, on a schedule or a dispatch from `main`. Oxide deploys v6-dev at 01:00 UTC; this run follows whatever deployment Oxide last published, so a failed Oxide night does not stop it, and a new Oxide deployment needs no zk.money change.

## What one night does

1. **Plan.** `plan_nightly_ids` (`packages/tooling/l1-deployer/src/nightly/plan_nightly_ids.ts`) chooses every unit ID and writes them to the step summary and the `nightly-dev-plan-<run>` artifact.
2. **Periphery.** `deploy-oxide-periphery.yml` deploys the root, the resolver and its operator, composes the app deployment and publishes the app manifest (`publication: manifest`).
3. **Relayer.** `oxide-periphery-relayer.yml` releases the relayer of the L2, pinned to the planned Portal.
4. **Observer.** `oxide-periphery-observer.yml` releases the L1 observer.
5. **Wallet.** `deploy-new-version.yml` deploys every layer of `dev`, with the environment app manifest (`https://cdn.dev.zk.money/manifest/v6/v6-dev/releases.json`) and the planned Portal as `OXIDE_PORTAL`.

Each step runs only after the one before succeeds. A failed step posts to the channel in the repository variable `NIGHTLY_ALERTS_SLACK_CHANNEL`, mentioning the Oxide on-call group.

## What the plan reads

- `oxidePeriphery.nightly` in `targets/dev.json`: the feature keys of the app.
- Oxide's `bridges/current.json` and bridges file under the target's `bridgeSite`: Oxide's deployment, its bridge IDs, tokens and Portals, its L2 and its Portal owner.
- The v6-dev seeds: the rows of the name-core seed are the bridges of the run, and the feature, fees and forwarding-table seeds.
- `NAME_OWNER`, `DOMAIN_OWNER` and `RESOLVER_OPERATOR` from SSM.
- The current app deployment: the one that `manifest/v6/v6-dev/apps/current.json` in the config-service bucket names, and the records of its name-core and forwarding table. A missing file means there is none.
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
| `fee` | The L1, the L2, the Portal owner, the ClaimFPC, the fee asset, the converter, and the pool terms other than the minimum |
| `ftb` | The name owner, the L2, the beneficiary row, the table's initcode, the rows, and the table it replaces |
| `dep` | Its accounts, its bridges and features, and the deployment it replaces |
| `rly` | The L1 and the L2 |

Two units can keep their current ID:

- The forwarding table stays while it has the night's name owner, L2 and beneficiary row, this build's initcode gives its address, and the night only appends to it: a token it lists keeps its Portal, and while name-core keeps its ID, a SIPA factory it lists keeps its fees.
- The app deployment stays while its accounts stay and it only gains bridges and features.

A replacement's digest covers the ID it replaces, so a later night never returns to an earlier ID. A failed night changes no ID: the next night reads the same current deployment and plans the same IDs.

The relayer and the wallet pin the Portal of the first bridge key of Oxide's deployment, in sorted order.

## Rotating IDs

Every contract of the Etherplan root takes its salt from its unit's mixer, and the root keys each instance by its role, not its ID. A new unit ID therefore replaces that role's contracts in the one `v6-dev` state.

A new `dep` on Portals that an earlier deployment lists leaves two entries on one Portal in the environment manifest, and the wallet selects the first. Delete the earlier entry by hand.

## When a night fails

1. Open the run from the Slack notice. The plan's step summary names the IDs and the deployment they replace.
2. A failure in a called workflow is a failure of that workflow: fix it as for a manual run, then dispatch `Nightly dev deploy` on `main`, or wait for the next night. The rerun plans the same IDs and continues from the records that the failed run wrote.
3. An error that a value is fixed for the ID of a zk.money unit means the plan missed a fixed input. Add it to `plan_nightly_ids` and its tests.

## Set up

- The repository variable `NIGHTLY_ALERTS_SLACK_CHANNEL` holds the channel ID, and the repository secret `SLACK_BOT_TOKEN` posts to it.
- The `oxide-periphery-dev` and `dev` GitHub environments allow `main`.
- The dev config store is bootstrapped once: dispatch `Deploy zkMoney` for `dev` with `bootstrap_generation` and `no_previous_generation` after clearing `profiles/v6/` and `artifacts/v6/` ([Delivery](../architecture/delivery.md)).
