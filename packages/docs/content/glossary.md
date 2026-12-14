# Glossary

Short definitions of the terms used across these docs.

## Your wallet

<span id="deposit-address"></span> <span id="curve"></span> _Deposit address._ A fresh Ethereum
address for money coming into your private balance. Your wallet makes a new one each time, and each
works on Ethereum only. Use an address once: a second payment to the same address links the two in
public. The deposit contract swaps USDC and USDT to DAI on the way in.

<span id="passkey"></span> _Passkey._ Your passkey opens your zk.money account and stays in your
device or password manager. It gives you a signing key, which approves payments, and a secret key,
which reads your balance and activity. See
[Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

<span id="payment-link"></span> <span id="paylink"></span> _Paylink._ A link that carries money. You
choose an amount and send the link to someone. Whoever holds it can claim the money until it
expires. If nobody claims it, you can cancel it before it expires, or reclaim it after, and the
money comes back to you. Treat a paylink like cash.

<span id="private-balance"></span> <span id="note"></span> _Private balance._ The money in your
zk.money account on the Aztec Network. Only you can see it and spend it.

<span id="payment-request"></span> _Request link._ A link that asks for a set amount. You share it
anywhere, and whoever opens it can send you the money. It carries no money until they do.

<span id="tag"></span> _Tag._ The name people use to send you money in zk.money, like
`bob.zk.money`. Your tag and your account address are a public pair on Ethereum. Anyone who knows
your tag can look up that address, but not your balance or activity.

<span id="zkmoney"></span> _zk.money._ The wallet: the web wallet and the desktop app. It is
non-custodial, so no zk.money or Oxide service holds your signing key or can move your money.

## Fees

<span id="fee-paying-contract"></span> _Fee-paying contract._ The contract on the Aztec Network that
pays network fees for zk.money users. Part of each deposit and withdrawal fee tops it up. While it
is empty, transactions wait.

<span id="network-fee"></span> _Network fee._ The fee for a transaction on the Aztec Network or
Ethereum. zk.money covers the Aztec Network fee for you today. You pay the Ethereum network fee when
you deposit, or when you do a step yourself.

<span id="tip"></span> _Tip._ The part of a deposit or withdrawal fee that pays whoever sends the
Ethereum transaction. A relayer takes it. Do that job yourself and you keep it. A **Fast**
withdrawal adds a separate prover tip, shown on the Speed row.

## The system

<span id="accountregistry"></span> <span id="nameregistry"></span> _Account registries._ The two
contracts on Ethereum that link your tag to your addresses. NameRegistry pairs your tag's hash with
your Ethereum account address. AccountMetadataRegistry pairs that account with your Aztec address
and a public key. Anyone who knows or guesses your tag can read both.

<span id="aztec-network"></span> _Aztec Network._ The private network where your zk.money balance
lives. It runs on Ethereum and keeps balances and payments private.

<span id="freeze"></span> _Freeze._ A permanent stop on new deposits to an Oxide portal, open to
anyone once the Aztec Network has moved to a new rollup. Withdrawals and refunds still work.

<span id="oxide"></span> _Oxide._ A protocol that runs alongside the Aztec Network and checks every
payment and withdrawal, so a fault in the Aztec Network's proving system cannot move your money on
its own. Oxide is separate from zk.money. Anyone can run an Oxide enclave, a relayer or a resolver.

<span id="enclave"></span> _Oxide enclave._ A sealed server that co-signs every payment and
withdrawal, so the token contract can trust a statement about balances it cannot read. Anyone can
run one.

<span id="oxide-portal"></span> _Oxide portal._ The contract on Ethereum that holds the DAI behind
your private balance on the Aztec Network. It has no owner and cannot be upgraded.

<span id="oxide-relayer"></span> <span id="sweep"></span> _Oxide relayer._ The service that moves
your deposit from its deposit address into the Aztec Network, and sends the final Ethereum
transaction of a withdrawal. Anyone can do either job. See
[How to run a relayer](/docs/run-a-relayer).

<span id="oxide-resolver"></span> _Oxide resolver._ The service that turns your tag into a fresh
deposit address when someone sends you money from an Ethereum wallet outside zk.money. It cannot
return a wrong address, because Ethereum checks the proof behind each lookup.

<span id="predicate"></span> _Predicate._ The outside service that checks Ethereum addresses against
a sanctions policy before a deposit or withdrawal. The check runs offchain.

## Keys and messages

<span id="secret-key"></span> _Secret key._ The key your passkey creates to read your balance and
activity. It cannot move your money. See
[Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

<span id="signing-key"></span> _Signing key._ The key that approves every payment. Its private part
never leaves your passkey. See [Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

<span id="xmtp"></span> _XMTP._ The messaging network zk.money uses for requests between contacts
and for finding a contact. It does not carry money. A payment's tag and memo travel on the Aztec
Network, inside the transaction.
