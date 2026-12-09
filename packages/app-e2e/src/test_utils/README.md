# e2e test harness: the periphery half

This directory holds zk.money's half of the harness that the app e2e suites use. Oxide keeps the other half, the harness of its bridge suites, in `@oxide/end-to-end` (`vendor/oxide/yarn-project/end-to-end/src/test_utils/`): the topology root, the portal fixtures, the TEE fixtures and the bridge knobs. Its README describes the modes, the domain fixtures and the rules. This half follows the same rules.

A suite runs on one of two topology roots. `rollup/rollup_setup.ts` is Oxide's root on anvil and upstream's e2e node. `rollup/light_rollup_setup.ts` is a root on zk.money's light node and L1 sim (`packages/sdk/test/lightnode`): it starts in seconds, seals each transaction into a block of its own and proves the block at once. Both give Oxide's `RollupRoot`, which is what Oxide's portal, TEE and L1 fixtures read, and `AppRollupRoot` adds the periphery that both deploy. A suite on the light node is named `*.light.test.ts` and runs under `vitest.light.config.ts`.

Three modules here build on oxide's module of the same path, and add what the periphery needs:

| Module                     | Adds to oxide's module                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `rollup/rollup_setup.ts`   | The name registry stack, the ETH/USD feed stub (`l1/price_feed_stub.ts`), and `proverId`                        |
| `portal/portal_factory.ts` | The subsidies and executors of each portal, and their pricing                                                   |
| `portal/portal.ts`         | Withdrawals and refunds through the plain and stablecoin withdrawal executors, with oxide c6806ecc's signatures |

Oxide's withdrawals and refunds pay the recipient as its own executor. The withdrawals and refunds here pay through the periphery's executors, so their relayer tips reach the tip recipient.

| Folder                 | Modules                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `l1/`                  | `l1.ts` (L1 keys, deploys and waits), `chain.ts` (the L1 sim with no rollup), `smart_account.ts` (passkey accounts and UserOp signatures), `gas.ts` (the L1 gas knobs: the next base fee, a base fee held on each block, and the ETH/USD price), `relayer_transaction.ts` (reads a relayer transaction), `price_feed_stub.ts`, `entry_point.ts`                                                                           |
| `tee/`                 | `deploy_local_tee_registry.ts`                                                                                                                                                                                                                                                                                                                                                                                            |
| `resolver/`            | `name_resolution.ts` (the resolver stack and its operator)                                                                                                                                                                                                                                                                                                                                                                |
| `deposit/`             | `deposit_l1.ts` (a portal with its deposit path, and SIPA helpers)                                                                                                                                                                                                                                                                                                                                                        |
| `migration/`           | `metadata_migration.ts` (two rollups on one L1 for the metadata migration suites)                                                                                                                                                                                                                                                                                                                                         |
| `inter_rollup/`        | The destination side of the inter-rollup migration tests (`inter_rollup.migration.ts`): `source_process.ts` (a source runner from its pinned artifact, or the current code's runner staged from the checkout for the current-code source), `cutover.ts` (the shared Registry switch and the portal reads), `destinations.ts` (the destination portal for each underlying), `migration_step.ts` (named steps for failures) |
| `../migration_runner/` | The current code's source runner, which the current-code source and the migration tests of every later release run as a source                                                                                                                                                                                                                                                                                            |
| `relay/`               | `relay_stack.ts` (aztec-relay's L1 contracts, its ledger, the RelaySponsor and the withdrawal adapter next to a suite's rollup, with its relayer and a prover node that proves only for latency tips), `relay_exit.ts` (the second transaction of a relayed exit, through the SDK's builder) |
| root                   | `relayer_harness.ts`, `deposit_periphery.ts` (the relayer harness), `withdrawal_relayer.ts` (a production relayer that finalizes the withdrawals of one portal), `gas_ladder.ts` (the rungs and the cases of the subsidy suites), `fixtures/`                                                                                                                                                                             |

## Gas scenarios

Every relayer suite runs at the production profit floor, with one exception. A record update by user operation pays the relayer nothing, so its scenarios run a relayer with `allowUnprofitable`, as on mainnet: `e2e_record_update` and the record step of the `frozen-notes-direct-record` row of `inter_rollup.migration.ts`. All other scenarios keep the floor. There are two kinds of relayer suite:

- An **economics suite** sits near the floor and asserts what the relayer is paid against what its gas costs:
  - `e2e_relayer_floor` checks the relayer's floor, which is the same code for every L1 operation. It executes an operation only when the payout covers its floor, defers a short one without charging an attempt, and executes it when the condition comes back down.
  - `e2e_withdrawal_subsidy` checks what the withdrawal subsidy pays: the subsidy comes on top of the tip, and it pays for no more gas than the relayer transaction used.
- A **functional suite** checks a flow, such as a deposit or a registration. The floor is on, but it does not decide the result, and the suite asserts no payout against gas. The suite clears the floor in one of two ways:
  - With `FLOOR_CLEARING_ETH_USD` (`l1/gas.ts`): `e2e_deposit_l1_operation_relayer`, `e2e_registration_relayer_submission` and `e2e_fpc_funding`. The suite keeps the production fees and sets the ETH/USD feed to this price before the relayer quotes. At this price every production payout clears the floor by a wide margin. In these suites, only the relayer and the Oxide subsidies read the feed, so the sequencer and the prover see no change. `SwapEscrow` and `FPCFunderDAI` also read the feed for their swap min-out, so a suite that runs them keeps a real price.
  - With a large tip or reward at the 2,000 USD/ETH stub price: `e2e_withdrawal_l1_operation_relayer/*`, `e2e_swap_on_withdraw` and `e2e_l1_operation_relayer_submission`.

`l1/relayer_transaction.ts` reads a relayer transaction: its fees, the payout, the subsidy's share and the floor that the executor enforced, which is the relayer's gas to cover at the gas price of the transaction. `expectRelayerTransactionPaysItsGas` checks that the payout covers both the floor and the gas.

In `e2e_relayer_floor`, each row sets a base fee and an ETH/USD price with the knobs of `l1/gas.ts`, and states what the relayer does: it finalizes the withdrawal, defers it, or defers it and then finalizes it when the condition comes back down.

- To add a gas condition, add a row. Set the condition while the withdrawal is still unproven, because the relayer cannot quote it before the proof.
- To add a knob, put it in `l1/gas.ts` together with its first caller.

The subsidy suites (`gas_ladder.ts`) state the rule for users: with a sufficient subsidy (a funded pot whose cap does not bind), a profitable relayer executes the user's operation at a rung, which is a base fee and an ETH/USD price. The suites run every kind of operation that a subsidy pays for:

- `e2e_withdrawal_subsidy`: a withdrawal through the stablecoin withdrawal executor, paid by its subsidy, with the v6-prod pricing and the tip that the wallets send.
- `e2e_deposit_subsidy/sweeps`: a plain deposit's first sweep and its resweep, and a registration, all paid by the deposit subsidy, with the v6-prod subsidy config and the production fees of the DAI forwarding table row.

Each suite runs one rung for each flow, because the subsidy check tests each flow at its target corner, and its quote property tests sample lower gas and ETH prices. Each suite also runs the funding recovery case once.

Each kind of operation is a `LadderFlow`: how to prepare one operation, the user's share of the payout, and the bound of its subsidy. `executeAtRung` runs one operation at one rung. Every relayer transaction shows the rule's two sides:

- **Liveness:** the relayer executes the operation, and the payout covers both the floor that the executor enforced and the gas that the relayer transaction used. The payout is the user's share plus the subsidy's share, and the subsidy pays a share.
- **No overpay:** the subsidy pays no more than its pricing allows. The withdrawal subsidy pays for no more gas than the relayer transaction used. The deposit subsidy pays at most the gas cost of the relayer transaction plus its profit, which is at most the sweep fee, less the sweep fee.

The relayer decides on the subsidy in two more cases. Each suite runs the funding recovery case, and each of its other cases asserts the condition of the subsidy case:

- **The subsidy case:** the user's tip or fee is below the relayer's floor, and the subsidy lifts the payout over it. The case asserts that the user's share is below the `minPayout` the relayer sent, so the relayer executed the operation only because the payout it quoted counted the subsidy.
- **The funding recovery case** (`executeAfterRefill`): with an empty pot the relayer defers the operation, spends no attempt and sends no transaction. Once the pot is funded again, the relayer executes the operation. The base fee and the price stay the same throughout.

Each case runs at the highest rung at which its gas row in `gas.json` is live with the v6-prod config, and checks the row against its receipt. The withdrawal and the deposit sweeps run at the corner rung (`CORNER_RUNG`), the target corner of the subsidy check (`l1-contracts/subsidy-check/`): a 5 gwei base fee and ETH at $5,000. The registration is not live at 5 gwei (OX-2405), so it runs at 2 gwei, at `LADDER_ETH_USD`. Below the corner, the check shows that the sweep is within its row and live, not that the row is live at the target. The check is: the `gasToCover` that the relayer sent is at most `coverGas`, the payout is at least what the executor requires plus 1 token-wei, and the gas that the subsidy did not price is at most `unpricedGas`.

The deposit subsidy pays nothing for a credit below `minCreditedAmount`. A binding cap pays the cap, and a short pot pays its balance. Its forge tests pin these limits.

- The ETH/USD price is the gate between rungs. Only the relayer and the Oxide subsidies read the feed, so the sequencer and the prover see no change. A rung runs at its own ETH/USD price, or at `LADDER_ETH_USD` when it sets none.
- The base fee is chain-wide, as on mainnet. `holdL1BaseFee` pins it on each block while the sequencer and the prover keep sending.
- Tips start quiet. The relayer bids anvil's `eth_maxPriorityFeePerGas`, which is the lowest tip paid in the latest block and 1 gwei when it pays none (`QUIET_PRIORITY_FEE_PER_GAS`), capped at `MAX_PRIORITY_FEE_WEI` (0.1 gwei, `RELAYER_QUIET_PRIORITY_FEE_PER_GAS`). The check of each relayer transaction asserts that the relayer bid the capped tip. The Aztec L1 deploy pays tips of about 50 gwei, so a suite whose own deploys do not bring the tips down mines blocks with no tips first (`setNextL1BaseFee` with `mine`). Do this only in a suite that is not pipelined.
- USDC and USDT deposits swap only on mainnet (chain id 1), so the suites do not cover them.
- Each withdrawal of `e2e_withdrawal_subsidy` has one shape, so its gas does not depend on the order of the cases. The plain withdrawal executor takes a withdrawal fee, as in production. The relayer and the fee beneficiary already hold the token. The withdrawal is the only message that its Outbox epoch consumes, because a later message of an epoch writes a used word of the epoch's bitmap and costs about 17k gas less.
- To add a kind of operation, add a `LadderFlow`.
