# Investments

Investments is the zk.money account that holds ETH, beside Wallet for spending and Savings for interest. This page covers moving ETH in and out, and what is public.

## What users can do with ETH

ETH is the only asset in Investments. Users can deposit it from Ethereum, withdraw it to Ethereum and follow its price.

Users cannot buy ETH with DAI, send it to another user or move it to Wallet or Savings. ETH sent through **Deposit from another chain** lands in Wallet as DAI.

## Deposit ETH

1. Open **Investments** and select **Deposit**. ETH is also listed on the **Deposit** screen.
2. Open **Limits and fees** to check the limits.
3. Copy the address.
4. Send ETH to it on Ethereum.

The address is one of the [deposit addresses](/docs/glossary#deposit-address) Wallet uses. Use each one once. An [Oxide relayer](/docs/glossary#oxide-relayer) sweeps it: the address wraps the ETH into WETH and deposits it in the WETH [Oxide portal](/docs/glossary#oxide-portal), less the 0.00027 ETH network fee. The sheet shows the expected arrival time.

Each deposit credits at most 3 ETH. All users share 60 ETH of deposit capacity, which refills at 60 ETH a day. Limit right now shows how much fits at that moment. ETH over either limit is not lost. A deposit over Max per deposit stays at the address, and **Activity** offers **Recover**. Over the limit right now, it waits until capacity refills.

## Withdraw ETH

1. Open **Investments** and select **Withdraw**.
2. Paste an Ethereum address.
3. Enter the amount.
4. Select **Review** and check the fee.
5. Select **Withdraw ETH** and confirm with the passkey.

[Predicate](/docs/glossary#predicate) checks the address first; see [Address screening](/docs/address-screening). Each withdrawal takes up to 3 ETH. The fee comes out of the amount: a network fee that follows Ethereum gas prices, plus a 0.00007 ETH protocol fee. The address must be able to receive ETH. ETH arrives in one Ethereum transaction, once the Aztec Network proves the withdrawal.

## Price and risk

The price and chart come from DefiLlama, and the market figures from CoinMarketCap. The wallet reads both through zk.money's own server, which forwards each request without the user's headers. DefiLlama and CoinMarketCap see only zk.money's server. zk.money's server sees the user's IP address and the asset being priced, not their wallet address or balance.

ETH's price goes up and down, so a withdrawal can be worth less in dollars than the deposit was.

## What is private and what is public

An ETH balance sits on the [Aztec Network](/docs/glossary#aztec-network) like DAI in Wallet, so Ethereum does not show who holds it. [Oxide enclaves](/docs/glossary#enclave) decrypt amounts and addresses to check the operations they co-sign.

Ethereum shows each deposit's sending address, deposit address, amount and time, and each withdrawal's amount, receiving address and time. Neither shows the user's tag. Fewer deposits pass through the WETH portal than the DAI portal, so a deposit and a withdrawal of similar amounts are easier to connect. See [Privacy](/docs/privacy).

## Exit and trust

No zk.money service holds a user's keys or can move a user's ETH. The WETH portal runs the same contract as the DAI portal, with no owner, fixed caps and the same Oxide enclaves. The relayer and Oxide enclave steps on [Exiting zk.money](/docs/exit) apply to ETH. If no relayer finishes a withdrawal, **Activity** offers **Finalize manually**.

Deposit addresses reach the WETH portal through a forwarding table contract. A single Ethereum account, not a multisig, owns it and added the ETH route. The owner can add routes for new tokens and change who receives the fees, but cannot change a route it already added. See the [trust model](/docs/trust#parties).
