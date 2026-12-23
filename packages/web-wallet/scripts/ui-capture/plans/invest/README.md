# Investments plans

`invest.json` opens Accounts with 0.5 ETH held, then Investments, the Ether page held (top, then
About and Activity), View all into Activity filtered to ETH, then the Ether page while 0.5 ETH
arrives, and the bell. `bell.json` opens the bell on Investments and taps the ETH deposit, which
opens the Ether page. `bell-landed.json` opens the bell with the ETH and dollar deposits and a Sent
row, hovers the ETH row, taps it into the Ether page, opens the bell again and taps the dollar
deposit into Wallet. `bell-long.json` opens the bell with a dollar amount long enough to wrap.
`deposit.json` opens Add money's deposit address, where Ether follows the stablecoins, and picks it.
`activity.json` opens Investments with its newest activity under Assets, the Ether page's Activity
with its ETH deposits and withdrawal, then Wallet, which lists none of them. `bridge-eth.json` fills
0.1 ETH from Base in the bridge-in sheet, which lands in Investments, reviews it, then shows it
arriving. `bridge-eth-wait.json` shows the same sheet once the investing assets are read, then four
frames each while that read is pending and while it failed, with the amount and fee shimmering.
`bridge-eth-unread.json` shows ETH from Base filled and arriving in Investments with the investing
assets read, then arriving and arrived with them unread. `net-known.json` and `net-unknown.json`
show a 0.0998 ETH bridge-in from Base and a 0.5 ETH deposit on their way, on the status sheet,
Activity and its detail, the Ether page and the bell: at their net with their fees stored, then with
none, where Activity shows their gross and the Ether page leaves them out. `net-held-known.json` and
`net-held-unknown.json` show the Ether page with 0.3 ETH held and that bridge-in on its way, with
its fee quoted, then with none. `net-hero-known.json` shows the Ether page with nothing held and
both on their way, fees stored, for the hero's loader and its Withdraw off. `net-deposit-detail-known.json` and `net-deposit-detail-unknown.json` open the 0.5 ETH deposit's detail from Activity, with its fee stored, then with none. `withdraw.json` opens Withdraw on a typed address, opens the amount step's From picker with Wallet
and ETH from Investments, picks ETH, types 0.25 with To locked to ETH on Ethereum and Fast not
available, and reaches the review; then it opens the Ether page's withdraw sheet and reaches its review. `withdraw-network.json` takes the same amount step, opens its network picker, picks Base and its Ether, shows the bridge fee and an amount under Across's least, and reaches the review to Base. `break.json` walks
Accounts, Investments, the Ether page held (top, chart, About, lower) and arriving, and the bell,
for the narrow, large-text check: Run each at a phone and a desktop size:

```sh
pnpm ui:capture --plan scripts/ui-capture/plans/invest/invest.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bell.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bell-landed.json --viewport 402x879,1280x832 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bell-long.json --viewport 402x879,1280x832 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/withdraw-network.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/deposit.json --viewport 402x879,1280x832
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bridge-eth.json --viewport 402x879,1280x832 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bridge-eth-wait.json --viewport 402x879,320x700 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/bridge-eth-unread.json --viewport 402x879 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/net-known.json --viewport 402x879 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/net-unknown.json --viewport 402x879 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/net-held-known.json --viewport 402x879 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/net-held-unknown.json --viewport 402x879 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/net-hero-known.json --viewport 402x879,1280x832 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/activity.json --viewport 402x879,1280x832 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/withdraw.json --viewport 402x879,1280x832 --theme light
pnpm ui:capture --plan scripts/ui-capture/plans/invest/break.json --viewport 320x700 --theme light --text-scale 1.3
```

`?investFixture=<kind>` (`fixtures/invest-seed.ts`) needs an active `flowFixture`, and stays on
through the app's own navigation:

- `held`: ETH listed and priced at $3,424.80, up 1.21% today, with 0.5 ETH held, two older deposits,
  a withdrawal, a dollar deposit that landed today, and yesterday's send, already read.
- `arriving`: the same, with nothing held and 0.5 ETH on its way.
- `bridging`: as `arriving`, with 0.0998 ETH bridged in from Base, filled to an address not yet
  funded. Both carry their fees unless `?feeKnown=no`.
- `long`: as `held`, with a dollar deposit of $123,456,789,012,345.67.

`?investRead=pending|failed` holds the investing assets' read in that state, for the bridge-in sheet
and the status sheet.

`fixtures/invest.ts` stands in for the deployment's investing line and assets,
`fixtures/asset-units.ts` for the units they count in, `fixtures/invest-coins.ts` for Add money's
investing coins, and `fixtures/invest-tokens.ts` lists the coin Ether deposits take,
`fixtures/invest-withdraw.ts` prices a withdrawal as ETH from fixed fees, and
`fixtures/invest-lines.ts` lists the From picker's investing assets. The selectors,
stores and views are the wallet's own. These captures show what Investments draws; they deposit and
withdraw nothing.
