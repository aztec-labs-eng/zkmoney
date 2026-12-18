# Investments plans

`invest.json` opens Accounts with 0.5 ETH held, then Investments, the Ether page held (top, then About and Activity), View all into Activity filtered to ETH, then the Ether page while 0.5 ETH arrives, and the bell. `bell.json` opens the bell on Investments and taps the ETH deposit, which opens the Ether page. `bell-landed.json` opens the bell with the ETH and dollar deposits and a Sent row, hovers the ETH row, taps it into the Ether page, opens the bell again and taps the dollar deposit into Wallet. `bell-long.json` opens the bell with a dollar amount long enough to wrap. `deposit.json` opens Add money's deposit address, where Ether follows the stablecoins, and picks it. `withdraw.json` opens Withdraw on a typed address, opens the amount step's From picker with Wallet and ETH from Investments, picks ETH, types 0.25 with To locked to ETH on Ethereum, picks Fast and reaches the review; then it opens the Ether page's withdraw sheet, opens its Speed choice, picks Fast and reaches its review. `break.json` walks Accounts, Investments, the Ether page held (top, chart, About, lower) and arriving, and the bell, for the narrow, large-text check: Run each at a phone and a desktop size:

```sh
pnpm ui:capture --plan scripts/ui-capture/plans/invest/invest.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bell.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bell-landed.json --viewport 402x879,1280x832 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bell-long.json --viewport 402x879,1280x832 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/deposit.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/withdraw.json --viewport 402x879,1280x832 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/break.json --viewport 320x700 --theme light --text-scale 1.3
```

`?investFixture=<kind>` (`fixtures/invest-seed.ts`) needs an active `flowFixture`, and stays on through the app's own navigation:

- `held`: ETH listed and priced at $3,424.80, up 1.21% today, with 0.5 ETH held, two older deposits, a withdrawal, a dollar deposit that landed today, and yesterday's send, already read.
- `arriving`: the same, with nothing held and 0.5 ETH on its way.
- `long`: as `held`, with a dollar deposit of $123,456,789,012,345.67.

`fixtures/invest.ts` stands in for the deployment's investing line and assets, `fixtures/asset-units.ts` for the units they count in, `fixtures/invest-coins.ts` for Add money's investing coins, and `fixtures/invest-tokens.ts` lists the coin Ether deposits take, `fixtures/invest-withdraw.ts` prices a withdrawal as ETH from fixed fees, and `fixtures/invest-lines.ts` lists the From picker's investing assets. The selectors, stores and views are the wallet's own. These captures show what Investments draws; they deposit and withdraw nothing.
