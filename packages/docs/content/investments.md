# Investments

Investments is the zk.money feature that holds ETH (more to come).

## Deposit ETH

1. Open **Investments** and select **Deposit**. ETH is also listed on the **Deposit** screen.
2. Open **Limits and fees** to check the limits.
3. Copy the address.
4. Send ETH to it on Ethereum.

The address is one of the [deposit addresses](/docs/glossary#deposit-address) Wallet uses. Use each one once. An [Oxide relayer](/docs/glossary#oxide-relayer) sweeps it: the address wraps the ETH into WETH and deposits it in the WETH [Oxide portal](/docs/glossary#oxide-portal), less the 0.00027 ETH network fee.

Each deposit credits at most 3 ETH. All users share 60 ETH of deposit capacity, which refills at 60 ETH a day. Limit right now shows how much fits at that moment. ETH over either limit is not lost. A deposit over Max per deposit stays at the address, and **Activity** offers **Recover**. Over the limit right now, it waits until capacity refills.

## Withdraw ETH

1. Open **Investments** and select **Withdraw**.
2. Paste an Ethereum address.
3. Enter the amount.
4. Select **Review** and check the fee.
5. Select **Withdraw ETH** and confirm with the passkey.

[Predicate](/docs/glossary#predicate) checks the address first; see [Address screening](/docs/address-screening). Each withdrawal takes up to 3 ETH. The fee comes out of the amount: a network fee that follows Ethereum gas prices, plus a 0.00007 ETH protocol fee.

## Price risk

ETH is a cryptocurrency, and its price is volatile. It can rise or fall sharply in a short time, so the value of ETH in Investments can go down as well as up. Users can get back less than they put in. Past performance is not a guide to future returns. zk.money does not give investment advice.

## What is private and what is public

ETH held in Investments is private. Only deposits and withdrawals are public, because they are Ethereum transactions. See [Privacy](/docs/privacy).

## Exit and trust

No zk.money service holds a user's keys or can move a user's ETH. The WETH portal runs the same contract as the DAI portal, with no owner, fixed caps and the same Oxide enclaves. The relayer and Oxide enclave steps on [Exiting zk.money](/docs/exit) apply to ETH. If no relayer finishes a withdrawal, **Activity** offers **Finalize manually**.

See the [trust model](/docs/trust).
