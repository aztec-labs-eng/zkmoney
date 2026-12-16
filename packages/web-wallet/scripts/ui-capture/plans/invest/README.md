# Investments plans

`invest.json` opens Accounts with 0.5 ETH held, then Investments, the Ether page held (top, then About, Resources and Activity), View all into Activity filtered to ETH, then the Ether page while 0.5 ETH arrives, and the bell. `bell.json` opens the bell on Investments and taps the ETH deposit, which opens the Ether page. `deposit.json` opens Add money's deposit address, where Ether follows the stablecoins, and picks it. `trade.json` opens the Ether page on an account that holds ETH the profile names a trade for, with a buy on its way and a sale the relayer dropped among its orders. It then opens Buy ETH with an amount, its review and an amount over the Wallet's balance, Sell ETH with an amount and its review, and Activity with a finished buy among its rows. Run each at a phone and a desktop size:

```sh
pnpm ui:capture --plan scripts/ui-capture/plans/invest/invest.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bell.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/deposit.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/trade.json --viewport 402x879,1280x832
```

`?investFixture=<kind>` (`fixtures/invest-seed.ts`) needs an active `flowFixture`, and stays on through the app's own navigation:

- `held`: ETH listed and priced at $3,424.80, up 1.21% today, with 0.5 ETH held, two older deposits, a withdrawal, and a dollar deposit that landed today.
- `arriving`: the same, with nothing held and 0.5 ETH on its way.
- `trade`: `held`, with a buy on its way, a sale the relayer dropped and a buy done.

`fixtures/invest.ts` stands in for the deployment's investing line and assets, `fixtures/asset-units.ts` for the units they count in, `fixtures/invest-coins.ts` for Add money's investing coins, and `fixtures/invest-tokens.ts` lists the coin Ether deposits take. The selectors, stores and views are the wallet's own. These captures show what Investments draws; they deposit, withdraw, buy and sell nothing.
