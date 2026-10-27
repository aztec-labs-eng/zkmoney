---
title: Gold
---

# Gold

Gold lets a user hold tokenized gold privately beside Main. The token is Tether Gold (XAUt) on Ethereum, a bridge of its own in the pinned deployment. A user deposits XAUt to a fresh address, sees the balance in troy ounces with its USD value, and withdraws XAUt to an Ethereum address. Gold is a product test: the wallet shows it only where the deployment lists oxide's gold feature.

## Token choice

XAUt and PAXG hold about 97% of tokenized gold. On a mainnet fork on 2026-10-27, both credited a whole transfer: XAUt (`0x68749665FF8D2d112Fa859AA293F07A622782F38`, 6 decimals) and PAXG (18 decimals) charged no transfer fee. A bridge needs exact amounts, because a SIPA sweeps its balance and the Portal credits the sweep. A fee on transfer breaks that. Both tokens are upgradeable proxies, so their owners can add a fee or block an address later. One XAUt is one troy ounce, and the wallet shows ounces.

## Where Gold is found

Oxide lists gold as a feature of the deployment: a `features` entry `fea-gold-<tag>` with project `gold`, the XAUt bridge bound as role `gold`, and one contract, the `GoldUsdPrice` (oxide `l1-contracts/src/periphery/experiments/gold/`). Front-core's `resolveGold` (`goldDeployment.ts`) reads the bridge and the contract off the feature. The web wallet's `getGold` (`goldGateway.ts`) reads the contract's `PORTAL()` once per profile and refuses Gold (`GoldPriceMismatchError`) unless it is the gold bridge's Portal. A deployment without the feature, or with a feature that binds no bridge of the deployment or lists no `goldUsdPrice`, shows no Gold. Adding the feature to a deployment needs no wallet release.

The XAUt row is a product row (see [SIPA deposits](sipa-deposits.md#rows-and-accepted-tokens)): the gold feature binds it, so Main's deposit surfaces do not offer it.

## Price

`GoldUsdPrice` reads a Chainlink feed of USD per whole token (XAU/USD for XAUt, 8 decimals) and returns it with 18 decimals. It reverts on an answer that is not positive, is in the future, or is older than `MAX_PRICE_AGE`. The XAU/USD feed updates once a day on trading days and not at weekends, so the gold feature's maximum age is four days, not the hour of the ETH/USD readers. The sdk reads it with `readGoldUsdPrice`. While the price cannot be read, the Gold screen shows the balance without a USD value, and a withdrawal cannot be quoted.

## Deposit

A deposit is an ordinary SIPA deposit. Every deposit address sweeps every deposit row, so XAUt sent to a fresh address lands in Gold. The Gold screen opens the deposit screen with only the XAUt row (`DepositScreen` `only`), and its minimum, limit and fee rows show XAUt units. The XAUt row's sweep tip and the Portal's caps are in XAUt base units. While a registration is owed, the Gold deposit waits, because a registration address takes only the fee token.

## Withdraw

`submitGoldWithdrawal` burns XAUt through the gold bridge's `PlainWithdrawalExecutor` to the recipient, one sponsored burn through `runBurn`, as Main's withdrawals. The executor takes its `FEE` in XAUt. The release's relayer tip is priced in XAUt: `quoteGoldReleaseTip` prices the executor subsidy's `modeledTxGas` at the relayer's quote price, converts it at the gold price, and adds the wallet's margin. The sdk's `relayerTip` withdrawal option puts that tip in the burn's user payload in place of `WITHDRAW_RELAYER_TIP`, which is 0.1 of an 18-decimal dollar token. The published USD withdrawal limit counts gold at the live price (`goldUsdValuation`), and the Portal's `TX_AMOUNT_CAP()` applies in XAUt units.

## Subsidies and the relayer

Oxide's `DepositSubsidy` and `PlainWithdrawalSubsidy` price their token at one USD per whole token. For gold they would overpay about 4,000 times, so a gold bridge seed disables the withdrawal subsidy, sets every subsidy limit to 0, and nobody funds them. The gold tip pays the whole release.

Oxide's relayer values a payout token at one USD per whole token unless it is configured otherwise. `--l1-operations-token-usd-prices <xaut>=<goldUsdPrice>` (`OXIDE_RELAYER_L1_OPERATIONS_TOKEN_USD_PRICES`) makes it value XAUt with the `GoldUsdPrice`. A relayer without that option values a gold tip at one USD per ounce and defers it as unprofitable, so gold sweeps and releases wait for a relayer that has it, or for the user's own sweep.

## Buying gold

Buying gold with dollars is a swap, which is out of this feature. A swap into gold needs the XAUt bridge and the gold feature from the manifest, and the gold price for its quote.

## Sandbox

The sandbox deploys a mintable 6-decimal mock XAUt, a fixed $4,000 XAU/USD feed, a gold Portal with 2-ounce deposits, its forwarding-table row with a 25-unit sweep tip, a 25-unit executor fee, and the `GoldUsdPrice` (`packages/tooling/sandbox-env/scripts/lib/sandboxGold.ts`). `OXIDE_SANDBOX_GOLD=0` leaves it out. The mock token's `mint(address,uint256)` is open to anyone, so a test funds an address with `cast send`.
