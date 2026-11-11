---
title: Peer fiat ramps
description: Buying USDC into a SIPA address through Peer's app, and selling USDC from the wallet through Peer Cash
status: Current
---

# Peer fiat ramps

[Peer](https://peer.xyz) (formerly ZKP2P) is a permissionless peer-to-peer fiat ramp on Base. A seller locks USDC in Peer's escrow and names a payment handle, such as a Revolut or Cash App account. A buyer signals an intent against that deposit, pays the seller in fiat, and proves the payment. The proof releases the USDC to the address the buyer named. Peer's app can bridge the release to another chain through Relay, so the USDC can land on Ethereum.

The wallet uses Peer in both directions without a backend of its own:

- **Buy (on-ramp).** "Buy with cash" asks for the user's payment app, then opens Peer's buy page with that app picked and a one-time SIPA address as the recipient. Peer delivers USDC on Ethereum to that address, and the normal SIPA deposit path sweeps it to the user's private balance.
- **Sell (off-ramp).** The wallet sells through Peer Cash (`@zkp2p/cash`). A withdrawal funds an account that the wallet derives for the sale. The wallet moves the USDC to Base and lists it on Peer, and buyers pay the user's payment app.

The buy code is in `packages/web-wallet/src/features/peer/` (`peer.ts` and `PeerBuySheet`) and the deposit screen. The sell code is in `packages/front-core/src/core/services/ramp/peerCash.ts`, `packages/front-core/src/engine/peerCashOuts.ts`, `features/peer/peerCashOuts.ts`, `PeerCashForm`, `PeerCashStatus` and `WithdrawPeerScreen`.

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

## Sell: Peer Cash from the wallet

### Flow

1. The user opens Withdraw, picks "Fiat withdrawal", then picks Peer. The fiat step also lists Transak, and shows a provider that the deployment cannot offer as disabled, with the reason.
2. The user picks a payment app and a currency, and enters their handle and an amount of USDC. The apps come from Peer's `capabilities()`, without the apps that need Peer's identity attestation (`requiresIdentityAttestation`), which only Peer's browser extension can make. Peer's `estimate()` shows an oracle figure, labeled as not a quote.
3. Peer checks the sale before any funds move: `prepare()` registers the payee with Peer's curator, and the wallet discards the transactions it returns. A refused handle, currency or amount stops the flow here.
4. The wallet saves the cash-out in `peerCashOuts`, and waits until the write is durable. The record's index derives the sale's account from the master secret (`derivePeerCashAccount`).
5. `WithdrawFlow` opens on that account with USDC and the amount set, and withdraws the USDC and a gas share in ETH to it on Ethereum. It saves no contact. The user can still change the coin and the gas share there.
6. The `peerCashOuts` task takes the next steps while the wallet is open and signed in. It reads the account's balances, its pending nonces and its Peer orders, then:
   - bridges the Ethereum USDC to Base through Relay, with Relay's gas top-up, so the account also gets ETH on Base;
   - lists the Base USDC on Peer with `cashout()`;
   - saves the order's `depositId` once Peer's indexer has it.
7. The status reads `order(depositId)` while it shows, and follows only its `state` and `nextActions`. When `nextActions` has `withdraw`, the user can cancel. The unsold USDC returns to the account on Base.

### Recovery

The task works out each step from the chain, not from a saved phase, so a crash at any point resumes on the next run. It sends nothing while the account has an unmined transaction, so it never repeats a send whose outcome is unknown.

A new device can derive the same accounts, but it does not know which indexes were used ([LABS-179](https://linear.app/aztec-labs/issue/LABS-179)). Unsold USDC that returns to Base stays in the sale's account, and the wallet does not yet move it back.

### Gates

The Peer row is enabled on mainnet when the fresh-address withdrawal is available (`useFreshAddressAvailable`). The page builds Peer Cash on mainnet only, and loads the SDK on first use.

### Trust

The wallet's servers are not on the sale's path: the SDK takes no API key, the sale's key never leaves the browser, and only the maker can withdraw a deposit. Peer is trusted for the release, the same as a hosted provider: its attestation service signs the payment proofs. Relay is trusted for the bridge. For this demo the SDK runs in the wallet's origin with a signer ([LABS-178](https://linear.app/aztec-labs/issue/LABS-178) isolates it).

## Privacy

On-chain, the SIPA address and the withdrawal are fresh, so a Peer order does not link to the user's Aztec account. The fiat leg is not private:

- **Buy.** The seller sees the buyer's payment-app identity. Peer's records link that payment to the intent and to the SIPA address. Anyone who links the SIPA address to its sweep learns only that some private account received a deposit.
- **Sell.** Buyers see the seller's handle and the name on the payment account. Peer's curator gets the handle in plain text. Each deposit carries the payee's hash on-chain, so anyone can link sales to the same handle. Each sale uses a fresh account, so a sale does not link to the user's Aztec account or to other sales by address.

## Trust when buying

The wallet trusts Peer's app to honor `recipientAddress`. Peer's page shows the recipient, and the user can compare it with the address on the sheet. A wrong recipient on Peer's side costs the user the fiat they paid. It does not touch funds in the wallet.

## Alternatives not taken

- **Signal the intent from the wallet with `@zkp2p/sdk`.** This gives a fixed amount and an in-wallet order screen. It needs a Base key with ETH for gas, and the user's payment proof from Peer's extension or app unless the seller releases automatically. That is a second wallet to custody and fund, for a flow that Peer's app already runs.
- **Delivery straight to Aztec.** Peer would need an Aztec output route, which needs work on Peer's side. The SIPA route works now and becomes unnecessary if Peer adds one.

## Open questions

- Whether Relay's gas top-up works on a USDC route, and whether its $2 default covers the Base transactions. The sell flow is not exercised end to end.
- Whether to offer Peer for the registration deposit with an `inputAmount` that covers the ask after fees.
