---
title: Peer fiat ramps
description: Buying USDC into a SIPA address and funding a Peer sale from a withdrawal, with Peer's own app doing the fiat leg
status: Current
---

# Peer fiat ramps

[Peer](https://peer.xyz) (formerly ZKP2P) is a permissionless peer-to-peer fiat ramp on Base. A seller locks USDC in Peer's escrow and names a payment handle, such as a Venmo or Revolut account. A buyer signals an intent against that deposit, pays the seller in fiat, and proves the payment. The proof releases the USDC to the address the buyer named. Peer's app can bridge the release to another chain through Relay, so the USDC can land on Ethereum.

The wallet uses Peer in both directions without an integration agreement or a backend:

- **Buy (on-ramp).** "Buy with cash" asks for the user's payment app, then opens Peer's buy page with that app picked and a one-time SIPA address as the recipient. Peer delivers USDC on Ethereum to that address, and the normal SIPA deposit path sweeps it to the user's private balance.
- **Sell (off-ramp).** A withdrawal method sends USDC on Ethereum to an address that Peer gives the user. The user then completes a sell order on Peer, and buyers pay the user in fiat. Sellers need no stake on any payment app.

The code is in `packages/web-wallet/src/features/peer/` (`peer.ts` and `PeerBuySheet`), the deposit screen, and `WithdrawPeerScreen`.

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

### Payment apps and stake

The sheet names eight apps and links "Other apps" to Peer's full list:

| App | Currencies Peer takes | Buyer stake |
| --- | --- | --- |
| Revolut | USD, EUR, GBP and more | None |
| Wise | USD, EUR, GBP and more | None |
| Cash App | USD | None |
| Zelle | USD | None |
| Monzo | GBP | None |
| N26 | EUR | None |
| Venmo | USD | Equal to the order |
| PayPal | USD, EUR, GBP and 4 more | Equal to the order |

Peer's [Stake to Take](https://docs.peer.xyz/guides/for-buyers/staking) protects sellers on payment methods with a chargeback window. Today only Venmo and PayPal have one, 14 days long. A protected order locks buyer USDC equal to the order amount in Peer's `StakeVault` until the window ends. A buyer with too little stake cannot take the order. The sheet lists the six apps that need no stake first, and marks Venmo and PayPal "needs a stake".

Peer's app also confirms a payment with a proof from the payer's own payment-app session. On desktop, Peer's browser extension captures it. Peer's mobile apps do the same on a phone. Peer's app explains these steps. The wallet does not.

### Venmo and PayPal without a user stake

The wallet cannot remove the stake for Venmo and PayPal by itself. These are the ways to remove it:

- **Peer's deferred payouts.** Peer's docs announce an `OrchestratorV4` release in which a protected order settles without stake, and Peer holds the net USDC until the dispute window ends. For a SIPA purchase, the USDC would then arrive about 14 days after the payment. No wallet change is needed except the "needs a stake" hint.
- **Stake shared by zk.money.** Peer lets a stake owner authorize another buyer address. A zk.money account would back each user's protected orders, and an upheld chargeback would be paid from it. The user would give the wallet their Peer address, and a backend would authorize it on Base. This adds an operated Base key, a funded stake, abuse limits, and a chargeback cost for zk.money. It is a policy decision, so this change does not build it.
- **zk.money signals the order.** A backend could take the order itself with its own stake, as the Alternatives section describes. The user would still need Peer's extension for the proof, unless the seller releases automatically.

## Sell: a withdrawal that funds a Peer sale

### Flow

1. The user opens Withdraw and picks "Cash out with Peer".
2. The sheet links to Peer's sell page. The user signs in to Peer, starts a sell order, and gets an address for USDC on Ethereum.
3. The user pastes the address. The wallet screens it like any withdrawal address.
4. `WithdrawToWalletModal` sends USDC on Ethereum to the address. USDC is a swapped output, so it rides the swap escrow.
5. The user finishes the sell order on Peer. Buyers pay the user's fiat handle, and Peer releases the USDC to them.

The sheet does not save the address as a contact. Peer can give a different address for each top-up.

### Gates

The method shows on mainnet when the deployment names the swap escrow factory and the operation executor, which is the same check as the ether.fi method (`useSwapOutputsAvailable`). The fresh-address showcase flag also shows it, for design review.

## Privacy

On-chain, the SIPA address and the withdrawal are fresh, so a Peer order does not link to the user's Aztec account. The fiat leg is not private:

- **Buy.** The seller sees the buyer's payment-app identity. Peer's records link that payment to the intent and to the SIPA address. Anyone who links the SIPA address to its sweep learns only that some private account received a deposit.
- **Sell.** Buyers see the seller's payment handle. Peer links the handle to the sell order and to the address that funded it, which received a withdrawal.

## Trust

The wallet trusts Peer's app to honor `recipientAddress`. Peer's page shows the recipient, and the user can compare it with the address on the sheet. A wrong recipient on Peer's side costs the user the fiat they paid. It does not touch funds in the wallet.

For a sale, the wallet trusts that the pasted address belongs to the user's Peer account. The sheet warns the user to paste only an address that Peer gave them for Ethereum.

## Alternatives not taken

- **Signal the intent from the wallet with `@zkp2p/sdk`.** This gives a fixed amount and an in-wallet order screen. It needs a Base key with ETH for gas, a USDC stake for Venmo and PayPal, and the user's payment proof from Peer's extension or app anyway. That is a second wallet to custody and fund, for a flow that Peer's app already runs.
- **Delivery straight to Aztec.** Peer would need an Aztec output route, which needs work on Peer's side. The SIPA route works now and becomes unnecessary if Peer adds one.

## Open questions

- Whether Peer's sell flow takes USDC from Ethereum for every account type. The copy describes the step in general terms, and the sell flow is not exercised end to end.
- Whether to offer Peer for the registration deposit with an `inputAmount` that covers the ask after fees.
- Whether zk.money should share stake so that Venmo and PayPal buyers stake nothing. See "Venmo and PayPal without a user stake".
