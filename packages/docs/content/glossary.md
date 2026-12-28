# Glossary

Short definitions of the terms used across these docs.

## Your wallet

<span id="private-balance"></span> <span id="note"></span> **_Private balance._** The money in your
zk.money account, held privately on the [Aztec Network](#aztec-network). Only you can see it and
spend it.

<span id="deposit-address"></span> <span id="curve"></span> **_Deposit address._** A fresh Ethereum
address spun up for money coming into your private balance. Your wallet automatically makes a new
deposit address each time.

<span id="passkey"></span> **_Passkey._** Your passkey is a signing key stored locally on your
device or in your password manager. It is needed to read your balance and activity, and to approve
payments. If you lose all your passkeys, you lose your wallet. See [Signing key](#signing-key) and
[Secret key](#secret-key).

<span id="payment-link"></span> <span id="paylink"></span> **_Paylink._** A link that holds money in
it. You choose an amount, send the link to someone, and whoever holds the paylink can claim the
money until it expires. If nobody claims it, you can cancel the paylink before it expires, and the
money comes back to you. Treat paylinks like cash.

<span id="payment-request"></span> **_Request link._** A link that asks for a specific amount. You
share it, and whoever opens it can send you money easily.

<span id="tag"></span> **_Tag._** The public name people use to send you money, like `bob.zk.money`.
Your tag is public, but it does not show your balance or activity.

<span id="zkmoney"></span> **_zk.money._** The name of the web wallet and desktop app. zk.money is
fully non-custodial, open source and private by default.

## Fees

<span id="network-fee"></span> **_Network fee._** The fee for a transaction on the Aztec Network or
Ethereum. Today, Aztec Network fees are covered for you through the
[fee-paying contract](#fee-paying-contract), but you do pay Ethereum network fees when you deposit.

<span id="fee-paying-contract"></span> **_Fee-paying contract._** The contract on the Aztec Network
that pays network fees for zk.money users. Fees on deposits and withdrawals top up the fee-paying
contract.

<span id="tip"></span> **_Tip._** A fee that pays network operators for sending Ethereum
transactions. This is the role of a [relayer](#oxide-relayer). If you do the job yourself, you keep
the tip. Fast withdrawals also have a separate prover tip to speed up the transaction.

## The system

<span id="accountregistry"></span> <span id="nameregistry"></span> **_Account registries._** Two
contracts on Ethereum that link your tag to your addresses. The NameRegistry pairs your tag with
your Ethereum account address. The AccountMetadataRegistry pairs that account with your Aztec
address and a public key. Anyone who knows your tag can look up these addresses, but not your
balance or activity.

<span id="aztec-network"></span> **_Aztec Network._** The private network built on Ethereum where
your private balance lives. It keeps balances and payments private.

<span id="freeze"></span> **_Freeze._** A permanent stop on new deposits to an Oxide portal. Anyone
can trigger it once the Aztec Network has moved to a new rollup. Withdrawals and refunds still work.

<span id="oxide"></span> **_Oxide._** A protocol that runs alongside the Aztec Network and adds an
independent layer of security, so a fault in the Aztec Network's proving system cannot move your
money on its own. Oxide is separate from zk.money. Anyone can run an Oxide enclave, relayer or
resolver.

<span id="enclave"></span> **_Oxide enclave._** A sealed server that co-signs every payment and
withdrawal. It cannot spend your money, and nobody can read what it sees. Anyone can run one.

<span id="oxide-portal"></span> **_Oxide portal._** A contract on Ethereum that holds one token
behind your private balance: DAI for the wallet, ETH as WETH for [Investments](/docs/investments),
and vault shares for each [Savings](/docs/savings) vault. It has no owner and cannot be upgraded.

<span id="oxide-relayer"></span> <span id="sweep"></span> **_Oxide relayer._** The service that
moves your deposit from its deposit address into the Aztec Network, and sends the final Ethereum
transaction of a withdrawal. Anyone can do either job. See
[How to run a relayer](/docs/run-a-relayer).

<span id="oxide-resolver"></span> **_Oxide resolver._** The service that turns your tag into a fresh
deposit address when someone pays you from an Ethereum wallet outside zk.money. It cannot return a
wrong address, because Ethereum checks the proof behind each lookup.

<span id="predicate"></span> **_Predicate._** The outside service that checks Ethereum addresses
against a sanctions policy before a deposit or withdrawal. The check runs offchain.

<span id="swap-escrow"></span> **_Swap escrow._** A single-use contract on Ethereum that takes a
withdrawal, swaps or bridges it, and pays the address you chose. A relayer runs it, or you can run
it from an Ethereum wallet.

## Keys and messages

<span id="secret-key"></span> **_Secret key._** The key your passkey creates to read your balance
and activity. It cannot move your money. See
[Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

<span id="signing-key"></span> **_Signing key._** The key that approves every payment. Its private
part never leaves your passkey. See
[Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

<span id="xmtp"></span> **_XMTP._** The messaging network zk.money uses for requests between
contacts and for finding a contact. It does not carry money. A payment's tag and memo travel on the
Aztec Network, inside the transaction.
