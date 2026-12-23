---
title: Oxide code copied into the wallet
---

# Oxide code copied into the wallet

AGENTS.md forbids copying `@oxide/*` code to work around a repository boundary, unless `internal-docs/` records an exception with a rationale, an upstream issue, a parity check, and an owner with a removal condition. Moving Oxide's app into the wallet (ZKM-2244) needed two such exceptions. Everything else came across whole: oxide#1678 deletes it from Oxide, so it moved rather than copied.

## The deployer code that deploys the app

`packages/tooling/l1-deployer` deploys zk.money's Oxide periphery. Most of it is the app half of Oxide's deployer, which oxide#1678 deletes. The rest is a copy of generic deployer code that Oxide keeps and the app half calls: the Etherplan wrappers, the root's input preparation and plan check, the catalog and AWS parameter helpers, the bridge module the gadgets hang off, and the profiles. [`COPIED.md`](../../packages/tooling/l1-deployer/COPIED.md) lists every copied file with its Oxide path at c6806ecc and whether it is byte for byte or adapted.

- **Rationale:** after the split, Oxide's deployer no longer holds the app, and zk.money deploys the app on its own release cycle.
- **Upstream issue:** none applies today. The way back is for Oxide to publish its generic deployer code as a package.
- **Parity check:** the reuse proof (ZKM-2272) shows that the copy deploys exactly what Oxide's code deployed. Locally, `src/test/test_root_reuse.ts` loads Oxide's root at c6806ecc and zk.money's root beside Oxide's bridges-only root, and checks that every one of Oxide's resources keeps its logical ID, salt and constructor arguments. It leaves out the plain and stablecoin withdrawal executors, the bridges' withdrawal subsidies, the swap, Across, CCTP and Sky escrow features, and the `nameCore` and `forwardingRow` modules, which deploy and list one SIPA factory per SIPA type, as Oxide temp-main f7496754 does.
- **Owner and removal condition:** zk.money's team owns the copy. It goes when Oxide publishes the generic code as a package.

The rule asks for a test that fails when the copy and upstream drift apart. That fits badly here, because the copy is meant to diverge once zk.money owns it. Review decides whether the reuse proof is enough.

## The OTel collector and the L1 observer's Terraform

`iac/modules/oxide-periphery/` copies three of Oxide's Terraform modules and the observer part of Oxide's root. Oxide keeps them until cleanup, because its root still applies them during the switch-overs.

| Oxide path at c6806ecc | Wallet path under `iac/modules/oxide-periphery/` | |
| --- | --- | --- |
| `infra/modules/otel-collector/outputs.tf` | `otel-collector/` | byte for byte |
| `infra/modules/otel-collector/config.yaml.tftpl` | `otel-collector/` | the dimension sets of the observer's metrics changed |
| `infra/modules/otel-collector/{main,variables}.tf`, `README.md` | `otel-collector/` | wiring changed |
| `infra/modules/secure-bucket/*` | `secure-bucket/` | byte for byte |
| `infra/modules/l1-observer/outputs.tf` | `l1-observer/outputs.tf` | byte for byte |
| `infra/modules/l1-observer/{main,alarms,dashboard,variables}.tf` | `l1-observer/` | wiring changed, and the alarms and the dashboard read the relay check |
| `infra/root/l1_observer.tf` | `l1-observer.tf` | wiring changed |

The wiring changes are the `zkmoney-` prefix and the wallet target in AWS names, and the inputs that Oxide's root used to pass. The collector has since gained the global metrics forwarding, and every IAM role here takes an optional permissions boundary, which prod sets because its deploy role can only create roles that carry one (ZKM-2325). Metric namespaces and names, dimensions, `service.name`, alarm metric filters and the collector's config stay as Oxide has them, so metric names and alarms carry over. The exception is the L1 observer's relay check: its metrics, its alarms, its dashboard widgets and its dimension sets in the collector's config are this repo's, in place of Oxide's SIPA sweep and refund checks.

- **Rationale:** zk.money's staging and prod accounts can't reach Oxide's collector, and the config is specific to the services that move.
- **Upstream issue:** none needed. The duplication is temporary.
- **Parity check:** the copies started byte for byte as Oxide's c6806ecc files, apart from the wiring. To check, extract that tree from the submodule (`git -C vendor/oxide archive c6806ecc infra | tar -x -C "$tmp"`) and run `diff -ru` on each copy against it. Only the files the table marks as changed differ. Against the current pin, `otel-collector/README.md` differs too, because oxide#1678 edits Oxide's copy.
- **Owner and removal condition:** zk.money's team owns the copies. The exception ends when ZKM-2266 deletes Oxide's copies.

Known follow-up, carried over as is: the resolver gateway's log group is created as `/aws/lambda/<name>-gateway`, but the function is named `<short>-gateway`, so its logs go to an automatically created group with no retention.

## Smaller copies

- `packages/l1-contracts/solidity/test/core/OxidePortalBase.t.sol` is Oxide's c6806ecc test base, with its app half moved to one SIPA factory per SIPA type, as Oxide temp-main f7496754 does. Oxide keeps its bridge half, and the moved tests need the app half that oxide#1678 cuts out. It can shrink to the app half on top of Oxide's kept base once someone checks that the deploy order and the default withdrawal executor still match.
- The values of the constants only moved code reads: `ZkMoneyConstants.sol` (14 constants), the Noir crate `zk_money_constants` and `@obsidion/core/constants` (12 each). `packages/l1-contracts/scripts/check-constants.mjs` checks the Solidity copy against Oxide's `constants.nr`, and `packages/l1-contracts/src/zk_money_constants.test.ts` checks that the three copies agree.
