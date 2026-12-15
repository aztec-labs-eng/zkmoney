# Invest capture plans

`trade.json` opens `/invest` on an account that holds ETH the profile names a trade for
(`investFixture=trade`), with a buy on its way and a sale the relayer dropped under the card. It
then opens Buy ETH with an amount, its review and an amount over the Wallet's balance, Sell ETH with
an amount and its review, and Activity with a finished buy among its rows. The demo reads no deposit
coin for the asset, so the card shows no Deposit tile. Run it at a phone and a desktop size:

```sh
pnpm ui:capture --plan scripts/ui-capture/plans/invest/trade.json --viewport 1280x832,390x844
```
