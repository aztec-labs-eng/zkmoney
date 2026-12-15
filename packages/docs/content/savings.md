# Savings

Savings is an account inside zk.money that holds private vault shares earning a variable yield. The Wallet account holds funds for everyday payments, while Savings holds funds in a yield vault. Accounts shows both balances and their combined total.

## Available vaults

Users can choose between two vaults, each with a variable rate set by its protocol rather than zk.money:

- Sky Savings Rate: holds shares of Sky's savings vault (`sUSDS`), backed 1:1 by dollar assets (rated low risk in the wallet). Yield comes from Sky's protocol income, mainly overcollateralised lending and US treasury holdings.
- Steakhouse Prime on Morpho: holds shares of a Morpho vault curated by Steakhouse (`steakUSDC`), earning interest from USDC loans backed by BTC and ETH collateral (rated medium risk in the wallet).

Select a vault on **Savings** to open its Vault details (yield source, risk rating and withdrawal rules), or open **Earnings calculator** to model growth at an assumed rate.

## How Savings works

Wallet holds private DAI on [the Aztec Network](/docs/glossary#aztec-network), and Savings holds private vault shares (`sUSDS` or `steakUSDC`), each backed 1:1 by real tokens in its [Oxide portal](/docs/glossary#oxide-portal) on Ethereum.

Moves between Wallet and Savings run through Ethereum: the user signs a withdrawal on the Aztec Network, an [Oxide relayer](/docs/glossary#oxide-relayer) releases the funds, a single-use escrow (for Sky) or Oxide's multi-step executor (for Steakhouse Prime or vault switches) converts and deposits them into the target portal, and the wallet claims the private balance once Ethereum's message settles on the Aztec Network (usually about 40 minutes).

Each move uses a fresh derived Ethereum address, so observers cannot link it to the user's account; see [Privacy](/docs/privacy). Yield accrues inside the vault share price, so the displayed value ticks up without transactions and zk.money takes no share.

## Custody and control

zk.money is non-custodial. Every move requires the user's [passkey](/docs/glossary#passkey), and the destination and amounts are fixed at signing so no Oxide relayer can redirect funds or exceed its quoted [tip](/docs/glossary#tip). Funds are never pooled by zk.money. If no Oxide relayer runs the Ethereum step, **Activity** lets users finish or recover it from an Ethereum wallet.

## Move funds into or out of Savings

Keep the browser tab open until submission finishes; the rest completes in the background.

1. Open **Savings** and select **Add to Savings**, **Move to Wallet** or **Move money**.
2. Enter an amount (or select **Max**) and review the Network fee and estimated time.
3. Tick the terms box for zk.money's [Terms of Use](/terms) and the vault terms ([Sky Terms](https://docs.sky.money/legal/skybase-international/terms-of-use), [Sky Risks](https://docs.sky.money/legal/skybase-international/user-risks), [Morpho Terms](https://morpho.org/terms-of-use) and [Morpho Risks](https://docs.morpho.org/learn/resources/risks/)) when adding to Savings.
4. Select **Confirm move** and approve with the passkey.

Moves into Savings count towards the $5,000 per-withdrawal limit, fees included; see [Limits](/docs/limits). Moves back to Wallet follow only the vault portal's share cap.

## Costs and limits

Each move pays a Network fee for Ethereum gas tips. Moves into Savings also pay the withdrawal fee for the [fee-paying contract](/docs/glossary#fee-paying-contract); moves out of the Sky Savings Rate pay no protocol fee. Adding to Savings adds the fee on top (except with **Max**), while moving to Wallet deducts it from what lands. Funds cannot be spent during the 40-minute transit, and small or brief deposits may not recover round-trip fees.

## Troubleshooting moves

- Savings co-signer unreachable: the [Oxide enclave](/docs/glossary#enclave) co-signing Savings moves is temporarily down. Funds remain untouched; retry shortly.
- Amount below the Network fee: enter a larger amount or wait for lower Ethereum gas.
- Delayed move: open it in **Activity** to check its stage and run the Ethereum step manually if needed. For other issues, select **Report a bug** in **Settings**.
