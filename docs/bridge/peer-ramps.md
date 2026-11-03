---
title: Peer fiat ramps
description: Buying USDC into a SIPA address through Peer's app, and cashing out to a bank app through a Peer Cash order the wallet runs on a derived Base account
status: Current
---

# Peer fiat ramps

[Peer](https://peer.xyz) (formerly ZKP2P) is a permissionless peer-to-peer fiat ramp on Base. A seller locks USDC in Peer's escrow and names a payment handle, such as a Revolut or Cash App account. A buyer signals an intent against that deposit, pays the seller in fiat, and proves the payment. The proof releases the USDC to the address the buyer named. Peer's app can bridge the release to another chain through Relay, so the USDC can land on Ethereum.

The wallet uses Peer in both directions without an integration agreement or a backend:

- **Buy (on-ramp).** "Buy with cash" asks for the user's payment app, then opens Peer's buy page with that app picked and a one-time SIPA address as the recipient. Peer delivers USDC on Ethereum to that address, and the normal SIPA deposit path sweeps it to the user's private balance.
- **Sell (off-ramp).** "Cash out to your bank app" withdraws to a fresh Base account the wallet derives, and lists the USDC on Peer as a Peer Cash order. Buyers pay the user by Revolut, Cash App, Zelle or Chime, and Peer releases the USDC to them. Sellers need no stake on any payment app. On a deployment without the route, the older link-out method sends USDC on Ethereum to an address the user copies from Peer.

The buy code is in `packages/web-wallet/src/features/peer/` (`peer.ts` and `PeerBuySheet`) and the deposit screen. The cash-out code is in `packages/front-core/src/core/services/peerCash/`, `packages/web-wallet/src/features/peer/peerCash.ts` and `WithdrawCashOutScreen`.

## Buy: Peer to a SIPA address

### Flow

1. The user opens Deposit funds and taps "Buy with cash". The same row is on the USDC address sheet.
2. The wallet picks USDC and derives a fresh SIPA address, as for any other deposit.
3. The Buy with cash sheet lists payment apps. Each one opens Peer's buy page in a new tab with that app picked.
4. The wallet shows the USDC address sheet in its waiting state, as it does after a copy, and watches the address.
5. On Peer, the user chooses the amount, pays the seller, and Peer proves the payment.
6. Peer releases USDC on Base and bridges it to the SIPA address on Ethereum.
7. The SIPA rail sees the funds, and the sweep credits the user's private balance. On mainnet the sweep swaps USDC into DAI.

Peer's buy page reads referrer parameters from its URL. The wallet sets these:

| Parameter | Value | Effect on Peer's page |
| --- | --- | --- |
| `paymentPlatform` | The picked app, such as `revolut` | Selects the payment app. |
| `inputCurrency` | The app's currency, for an app Peer takes in one currency | Selects the currency. Peer drops `paymentPlatform` when the currency does not match the app. |
| `toToken` | `1:<USDC on Ethereum>` | Selects USDC on Ethereum as the output, which Peer reaches through Relay. |
| `recipientAddress` | The SIPA address | Fills the recipient and shows it with a copy button. |
| `referrer`, `referrerLogo` | `zk.money` and the wallet's favicon | Shows Peer's integration banner. |
| `callbackUrl` | The wallet's origin | Adds a "go back" button after the order completes. |

The wallet does not set the amount. The user picks it on Peer, where the quotes are. A multi-currency app, such as Revolut or Wise, gets no `inputCurrency`, so Peer uses the visitor's local currency.

### Why a SIPA address fits

A SIPA address is single-use and needs one transfer of a supported token. A Peer order makes exactly one delivery to one recipient. The wallet therefore reuses the whole SIPA path: address derivation and publishing, the balance watch, limits and capacity, the sweep, recovery, and Activity rows. It adds no new state.

The wallet signs nothing on Base. It holds no Base key, no ETH for gas, and no Peer stake. Peer's app owns the intent, the payment proof, and the release.

### Gates

- **Mainnet only.** Peer runs on Base mainnet, and its only route to an Ethereum address uses mainnet USDC. `peerBuysToken` is true only for USDC on chain 1.
- **Plain deposits only.** A registration deposit asks for a set amount, and a Peer purchase delivers whatever the order sells, less Peer and bridge fees. The sheet hides Peer for a registration address.

### Amounts

The amount that arrives is less than the fiat paid. It loses the seller's rate, Peer's protocol fee, and the Relay fee for the Base to Ethereum leg. The sweep then charges the deposit fee and swaps USDC into DAI. An amount below the deposit minimum, or above the per-transaction limit, takes the same paths as any other deposit to the address. The limits drawer on the sheet shows both.

Small orders have thin liquidity on Peer, and the Ethereum leg has a fixed cost. Purchases of a few dollars can fail to get a quote or lose a large share to fees.

### Payment apps

The sheet offers the apps whose buyers Peer does not ask to stake and that had sellers in a 30-day read of Peer's indexer (October 2026). Monzo, N26 and Mercado Pago had no orders and no quotes, so the sheet leaves them out.

| App | Currencies Peer takes |
| --- | --- |
| Revolut | USD, EUR, GBP and more |
| Wise | USD, EUR, GBP and more |
| Cash App | USD |
| Zelle | USD |
| Chime | USD |

Peer's [Stake to Take](https://docs.peer.xyz/guides/for-buyers/staking) protects sellers on payment methods with a chargeback window. Today only Venmo and PayPal have one, 14 days long. A Venmo or PayPal order locks buyer USDC equal to the order amount in Peer's `StakeVault` until the window ends, so the sheet leaves both out. Peer's governance can change the windows (`getRiskWindow` reads them on-chain), and `PEER_METHODS` must follow.

Peer's app also confirms a payment with a proof from the payer's own payment-app session. On desktop, Peer's browser extension captures it. Peer's mobile apps do the same on a phone. Peer's app explains these steps. The wallet does not.

## Sell: a Peer Cash order on a derived Base account

### Flow

1. The user opens Withdraw and picks "Cash out to your bank app".
2. The user picks one or more apps, enters their handle on each, and enters an amount. The sheet shows what buyers would pay at today's rate and Peer's recent first-fill time.
3. The wallet derives a fresh Base account and burns the amount into a `MultiStepExecutor` route that pays that account.
4. A relayer releases the burn on L1. The route runs two lanes:
   - **Gas lane:** 1 DAI opens a LI.FI order that delivers ETH on Base to the account.
   - **Main lane:** the rest becomes USDC through the Maker PSM and crosses to the account on CCTP, as a standard transfer with no fee.
5. The session's cash-out task fetches Circle's attestation for the release tx and mints the USDC on Base from the account, paying gas from the gas lane.
6. The task lists the whole USDC balance as a Peer Cash order, with one payout leg per app.
7. Buyers fill the order, all at once or in parts. Each buyer pays the user in fiat and proves it, and Peer releases that part of the USDC to the buyer.
8. "Stop selling" closes the order once no buyer holds a live intent. The task then bridges the unsold USDC back to a fresh deposit address through Across, which delivers DAI, and the deposit sweeps into the private balance.

The sheet lists the account's cash-outs with their state and how much has sold. The withdrawal itself shows in Activity like any other.

### The Base account

`deriveCashOutAccount(masterSecret, index)` derives the account as a keccak scalar of the master secret and `zk.money:peer-cash:<index>`, the same pattern as the Oxide account keys. Each cash-out takes the next index, so no two cash-outs share an account, and nothing on chain links one to another.

A wallet restored from its secret re-derives the accounts. The first task run in a session probes indexes from 0 until it finds an account with no Base nonce and no balance. For each used account the store does not hold, it reads the account's Peer orders: an open order is filed as selling, anything else as unsold USDC to bring home. A new cash-out also skips any used account, so a second device never reuses one.

### Gas

The wallet follows the bridging work's rule that a user never holds ETH: fees come out of the token being moved (OX-1827, and the September discussion in #team-oxide that favored tips over paymasters). The gas lane spends 1 DAI on ETH on Base. It must deliver at least 0.00005 ETH, which one DAI covers while ETH trades under about $20,000. That ETH pays for the mint, the order, its close, and the bridge back. An unfilled LI.FI order refunds its DAI on L1 to the same account. If the gas lane does not fill, the USDC still waits on Base: a CCTP message with no destination caller can be minted by anyone, so a later mint, from the wallet once the account holds ETH or from any other sender, lands it at the account.

### Selling speed

A 30-day read of Peer's indexer (October 2026, Venmo and PayPal excluded) found that 82% of sell orders got at least one fill, 76% within 24 hours, with a median first fill of 62 minutes. Small orders fill slower: 17% of $20 orders filled within an hour. The cash-out uses what Peer Cash offers to sell faster:

- **Price.** Peer Cash fills at the live oracle rate with zero spread.
- **More buyers.** One order lists every app the user picks, and Revolut takes USD, EUR and GBP.
- **Partial fills.** Buyers can take part of the order.
- **Minimum.** A cash-out is at least $10. One dollar of it goes to gas.

### Gates and assumptions

The method shows on mainnet when the pinned deployment lists a feature with project `multi-step` that binds the DAI bridge the wallet burns from (role `dai`). Oxide does not publish this feature yet, so the wallet reads the keys below, which this change defines:

| Kind | Key |
| --- | --- |
| Contract | `multiStepExecutor`, `makerPsmAdapter`, `cctpAdapter`, `lifiIntentAdapter` |
| Variable | `litePsm`, `usdc`, `lifiInputSettler`, `lifiInputOracle`, `baseLifiOutputSettler`, `baseLifiOutputOracle` |

The route also assumes that Oxide's relayer releases withdrawals through the `MultiStepExecutor`, and that the executor takes no withdrawal fee (oxide#1464). The route builders come from `@oxide/l1-contracts/multi_step` (oxide#1466).

### Link-out fallback

On a deployment without the route, the method falls back to "Cash out with Peer", which needs the swap escrow factory and the operation executor (`useSwapOutputsAvailable`):

1. The sheet links to Peer's sell page. The user signs in to Peer, starts a sell order, and gets an address for USDC on Ethereum.
2. The user pastes the address. The wallet screens it like any withdrawal address.
3. `WithdrawToWalletModal` sends USDC on Ethereum to the address through the swap escrow.
4. The user finishes the sell order on Peer.

The sheet does not save the address as a contact. Peer can give a different address for each top-up.

## Privacy

On-chain, the SIPA address and the withdrawal are fresh, so a Peer order does not link to the user's Aztec account. The fiat leg is not private:

- **Buy.** The seller sees the buyer's payment-app identity. Peer's records link that payment to the intent and to the SIPA address. Anyone who links the SIPA address to its sweep learns only that some private account received a deposit.
- **Sell.** Buyers see the user's payment handle. Peer links the handle to the order and to its Base account. The account received a withdrawal, and its own derived key signs for it, so nothing on chain ties it to the user's name or to another cash-out.

## Trust

The wallet trusts Peer's app to honor `recipientAddress`. Peer's page shows the recipient, and the user can compare it with the address on the sheet. A wrong recipient on Peer's side costs the user the fiat they paid. It does not touch funds in the wallet.

For a cash-out, the wallet trusts Peer's escrow and its payment verification, and Circle, LI.FI and Across for the crossings. zk.money holds no key or account in the path: the user's own derived key signs every Base transaction. This differs from an off-ramp such as Bridge, where whoever controls the integrator's account can change a transfer's developer fee after the user starts it, with no cap. For the link-out fallback, the wallet trusts that the pasted address belongs to the user's Peer account.

## Alternatives not taken

- **Buy inside the wallet.** The wallet would signal the intent itself and show "pay $X to @seller" with a deep link. Without Peer's extension, only sellers with automated release can complete it, and those exist only for Wise and Cash App. Every web integration that skips Peer's site uses Peer's extension or a branded copy of it for the proof, and only native apps can capture it on a phone. Buying stays on Peer's page, which runs the proof on desktop and in Peer's mobile app.
- **A paymaster for Base gas.** A zk.money paymaster would sponsor the cash-out account's transactions. Oxide removed its own paymaster and bundler, and prefers fees taken from the token moved, so the route buys gas with a lane instead.
- **Delivery straight to Aztec.** Peer would need an Aztec output route, which needs work on Peer's side. The SIPA route works now and becomes unnecessary if Peer adds one.

## Open questions

- The `multi-step` feature keys above are this change's proposal. Oxide must publish the feature, and its relayer must release through the `MultiStepExecutor`, before the cash-out shows.
- No cash-out ran end to end. The route, the mint, the order and the bridge back are tested against fakes of each service.
- Whether to offer Peer for the registration deposit with an `inputAmount` that covers the ask after fees.
