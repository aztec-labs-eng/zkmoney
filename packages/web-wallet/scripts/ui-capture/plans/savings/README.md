# Savings plans

`funded.json` opens `/savings` on an account with one funded Sky holding, then the account menu and a move in up to its review. Run it at a phone and a desktop size:

```sh
pnpm ui:capture --plan scripts/ui-capture/plans/savings/funded.json --viewport 402x879,1280x832
```

`?savingsFixture=funded` (`fixtures/savings-seed.ts`) needs an active `flowFixture`, and each path a plan loads carries it. It gives the demo what Savings reads:

- **Holdings.** The primed deployment gains a Sky savings bridge and one Sky feature that binds it, so the real `pinnedHoldings` and `holdingCatalog` list the holding.
- **Prices.** The demo's L1 answers the vault's `asset()` and `convertToAssets()`, now and a rate window ago, so the real price read gives a share price of 1.10 and a rate of 3.8%.
- **Shares.** 500 shares under the demo account in the balance store, worth $550.00, and the `firstBalance` milestone, which no sync reaches here.
- **Moves.** Through the moves store's transition: a claimed move in that cost $540.00, so the shares have earned $10.00, and a move in still on its way.

The demo builds no account service, so two reads are replaced at the capture boundary: `fixtures/savings.ts` hands the Savings line the demo account's address, and `fixtures/savings-quotes.ts` prices a move from the fixture's fees in place of an L1 quote. The selectors, the stores and every view are the wallet's own. `test/dev/captureSavings.test.ts` runs the wallet's holding and price reads over the fixture.

These captures show what Savings draws for this state. They do not burn, release, deposit or claim a move, and the plan confirms none.
