# Earn UI scaffold

The Earn screens use `EarnService` from front-core. The browser-local mock moves no funds and is enabled only by `VITE_EARN_MOCK_RAIL=true`. The wallet refuses that flag on mainnet. This scaffold follows Maria's **Earn** frames, with explicit bridge timing, fees and pending transfers for Leila's option 3.

## Local preview

With the workspace dependencies built, run from the repository root:

```sh
VITE_EARN_MOCK_RAIL=true corepack pnpm --filter @obsidion/web-wallet dev --host 127.0.0.1 --port 5178 --strictPort
```

Open [the local Earn preview](http://127.0.0.1:5178/earn?demo=recovery&earnMock=fast). The existing development-only demo supplies a wallet without chain access or a passkey. Vite hot reload shows source edits immediately. The deployed PR preview uses ordinary wallet sign-in; demo fixtures are development-only.

## Try the states

The controls at the bottom of Earn change the speed and scripts. Reset mock clears the simulated positions; Seed a $1,000 stake creates a funded state. Home's displayed balance stays unchanged. Streak preview buttons replace the simulated history with a funded 7, 30 or 100-day example.

| Query word    | State                                                                                 |
| ------------- | ------------------------------------------------------------------------------------- |
| `realistic`   | Bridge phases take about an hour in total.                                            |
| `fast`        | A move takes about 35 seconds.                                                        |
| `instant`     | A move completes immediately.                                                         |
| `stalled`     | Parks at L1 release; Check again rechecks it.                                         |
| `stuck-sweep` | Parks at conversion; manual actions are disabled.                                     |
| `sky-paused`  | Pauses a withdrawal at L1 finalization.                                               |
| `cap`         | Reduces available stake capacity to $400.                                             |
| `fail`        | Fails before the burn completes.                                                      |
| `frozen`      | Disables withdrawals.                                                                 |
| `reorg`       | Demotes a settled stake into a pending move.                                          |
| `seeded`      | Adds a completed $1,000 stake on first load.                                          |

Combine words, for example `?earnMock=fast,stalled,seeded`. The selection is latched in session storage; `?earnMock=off` clears it. Mock records persist in the wallet's browser storage. The development demo reseeds wallet fixtures when reloaded.

## Review checklist

- Add funds: drag the dollar slider, type an exact amount or choose Max. The slider stops at the quoted maximum. Check both placeholder fee rows, net credited amount, duration, and an operation stage before the sheet closes.
- Pending stake: Earn's headline remains unchanged; a separate transit line and history ladder show its progress.
- Completed stake: the headline and history show the credited amount after fees.
- Withdraw to Home: typed dollars convert to shares; Max respects the $2,500 limit; the quote shows the net arrival.
- Home: its real balance stays unchanged on the mock; the banner uses the same rate as Earn.
- Add funds is always a one-time transfer. Manual recovery actions stay disabled.
- Earning streaks count completed days with a funded balance. Top-ups and partial withdrawals keep the start date; a full withdrawal ends the current streak. Milestones at 7, 30 and 100 days award no extra yield.

## Connect the real adapter

Implement `EarnService` in place of the mock in `earnGateway.ts`. Supply private sUSDS shares, their DAI value, the current rate and health, quotes and paired withdrawal/deposit records. Amounts crossing the port are base-unit `bigint`. Stake inputs are DAI; exit inputs are shares.

Follow `EARN_SWITCHOVER_CHECKLIST` in the gateway: enable Earn from the actual adapter, gate the route on activation and sponsored-rail eligibility, and remove the mock flag from preview builds. The real adapter must validate each submitted move against current fees, balances, limits and sponsorship. Optional capabilities control which UI actions appear. Supply `EarnPosition.earningSince` as the verified Unix-millisecond start of the current uninterrupted funded period. Omit it when the date is unknown; the UI shows a neutral earning state without inventing a streak. Daily app visits are not required.

Global Activity integration, real manual recovery, and an exit-to-Ethereum sheet remain follow-ups. No Sky contracts, deployment or real adapter are implemented here. See [the handoff](../../../../../docs/earn/HANDOFF.md) and [the option-3 spec](../../../../../docs/earn/option3-spec.md).
