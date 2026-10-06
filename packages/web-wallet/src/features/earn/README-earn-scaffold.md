# Savings UI scaffold

The Savings screens use `EarnService` from front-core. The browser-local mock moves no funds and is enabled only by `VITE_EARN_MOCK_RAIL=true`. The wallet refuses that flag on mainnet. This scaffold follows Maria's **Earn** frames, with quoted timing, fees and simple pending transfer messages for the Sky escrow integration.

## Local preview

With the workspace dependencies built, run from the repository root:

```sh
VITE_EARN_MOCK_RAIL=true corepack pnpm --filter @obsidion/web-wallet dev --host 127.0.0.1 --port 5178 --strictPort
```

Open [the local Savings preview](http://127.0.0.1:5178/earn?demo=savings&earnMock=fast). The existing development-only demo supplies a wallet without chain access or a passkey. Vite hot reload shows source edits immediately. The deployed PR preview uses ordinary wallet sign-in; demo fixtures are development-only.

## Try the states

The controls at the bottom of Savings change the speed and scripts. Reset mock clears the simulated positions; Seed a $1,000 stake creates a funded state. Account's displayed balance stays unchanged. Streak preview buttons replace the simulated history with a funded 7, 30 or 100-day example.

| Query word    | State                                                                                 |
| ------------- | ------------------------------------------------------------------------------------- |
| `realistic`   | Bridge phases take about an hour in total.                                            |
| `fast`        | A move takes about 35 seconds.                                                        |
| `instant`     | A move completes immediately.                                                         |
| `stalled`     | Parks at L1 release; Check again rechecks it.                                         |
| `stuck-escrow` | Parks at escrow execution; manual actions are disabled.                                     |
| `sky-paused`  | Pauses a withdrawal at L1 finalization.                                               |
| `cap`         | Reduces available stake capacity to $400.                                             |
| `fail`        | Fails before the burn completes.                                                      |
| `frozen`      | Disables withdrawals.                                                                 |
| `reorg`       | Demotes a settled stake into a pending move.                                          |
| `seeded`      | Adds a completed $1,000 stake on first load.                                          |

Combine words, for example `?earnMock=fast,stalled,seeded`. The selection is latched in session storage; `?earnMock=off` clears it. Mock records persist in the wallet's browser storage. The development demo reseeds wallet fixtures when reloaded.

## Review checklist

- Home: switch between Account and Savings. Account uses the existing wallet balance and actions. Savings shares its position with the detail page, shows six decimal places while earning, and links to the calculator and streak via View Savings.
- Move funds: swap Account → Savings and Savings → Account. Drag the dollar slider, type an exact amount or choose Max. Check placeholder fees, net arrival and duration. The swap is disabled while submitting.
- Pending transfers: settled balances exclude amounts in transit. Activity says Moving funds, with no technical phase ladder. Delay and recovery notices remain visible.
- Completed transfers: Savings and its activity use the credited amount after fees. The mock leaves Account unchanged.
- Calculator: 1Y, 5Y and 10Y. Effective APY includes compounding; hypothetical monthly contributions arrive at month end. Earnings estimates after a day, month or year use the same compounded rate. Rates may change; these are projections.
- Transfers are always one-time. Manual recovery actions stay disabled.
- Streaks count completed funded days. Top-ups and partial withdrawals keep the start date; a full withdrawal ends the streak. Milestones at 7, 30 and 100 days award no extra yield.

## Connect the real adapter

Implement `EarnService` in place of the mock in `earnGateway.ts`. Supply private sUSDS shares, their DAI value, the current rate and health, quotes and correlated withdrawal/escrow/deposit records. Amounts crossing the port are base-unit `bigint`. Stake inputs are DAI; exit inputs are shares.

Follow `EARN_SWITCHOVER_CHECKLIST` in the gateway: enable Earn from the actual adapter, gate the route on activation and sponsored-rail eligibility, and remove the mock flag from preview builds. The real adapter must validate each submitted move against current fees, balances, limits and sponsorship. Optional capabilities control which UI actions appear. Supply `EarnPosition.earningSince` as the verified Unix-millisecond start of the current uninterrupted funded period. Omit it when the date is unknown; the UI shows a neutral earning state without inventing a streak. Daily app visits are not required.

Account transactions and global Activity include Savings transfers and preserve direction/pending filters. Real manual recovery and an exit-to-Ethereum sheet remain follow-ups. No Sky contracts, deployment or real adapter are implemented here. See [the handoff](../../../../../docs/earn/HANDOFF.md) and [the escrow integration map](../../../../../docs/earn/INTEGRATION.md).

Old `stuck-sweep` URLs still work. Saved mock fees, held phases and execution hashes migrate on load; this does not migrate mock records into live transfers.
