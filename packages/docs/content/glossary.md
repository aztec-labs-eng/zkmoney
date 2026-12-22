# Glossary

Terms used across these docs, in alphabetical order.

<span id="accountregistry"></span>
**AccountMetadataRegistry.** The contract on Ethereum that holds the Aztec address and a public key
for your Ethereum account address. The [NameRegistry](#nameregistry) pairs that account with your
tag.

<span id="aztec-network"></span>
**Aztec Network.** The private network that holds your notes and your balance.

<span id="curve"></span>
**Curve.** Where the deposit contract swaps USDT to DAI, through Curve's 3pool. USDC is changed to
DAI through Maker's LitePSM instead.

<span id="deposit-address"></span>
**Deposit address (SIPA).** A Segregated Incoming Payment Address: a fresh Ethereum address for
funds coming in. It shows nothing about you, and each deposit uses a new one.

<span id="enclave"></span>
**Enclave.** A sealed server that co-signs every token operation — a transfer within the Aztec
Network, a withdrawal to Ethereum — so the token contract can trust a statement about notes it
cannot read. Anyone can run one.

<span id="fee-paying-contract"></span>
**Fee-paying contract.** A standalone contract that covers network fees for everyone using
zk.money, so you never need to hold gas. Deposits and withdrawals top it up.

<span id="freeze"></span>
**Freeze.** A permanent stop on an Oxide portal, open to anyone once the Aztec Network has moved to
a new rollup. It stops new deposits and fixes the portal to the state it had at the freeze. Balances
come back through the refund routes, each of which needs a proof from your wallet and an enclave
signature.

<span id="nameregistry"></span>
**NameRegistry.** The contract on Ethereum that pairs the hash of your tag with your Ethereum
account address. Anyone who knows or guesses your tag can look up that account.

<span id="note"></span>
**Note.** A private record of value on the Aztec Network.

<span id="oxide"></span>
**Oxide.** A protocol that runs "alongside" the Aztec Network, providing an independent layer of
security against vulnerabilities in the Aztec Network's proving system. It is separate from
zk.money. A deployed portal has no owner, and the roles around it are permissionless: anyone can run
an enclave that co-signs token operations, a relayer, or a resolver. Deploying a new portal and
pairing it with its token contract on the Aztec Network is reserved to the owner of Oxide's portal
factory.

<span id="oxide-portal"></span>
**Oxide portal on Ethereum.** Holds one token on Ethereum while the Aztec side holds your private
claim on it. The Wallet portal holds DAI, and the [Investments](/docs/investments) portal holds ETH
as WETH. Each [Savings](/docs/savings) vault has its own portal for its vault shares.

<span id="oxide-relayer"></span>
**Oxide relayer.** Moves a deposit from its arrival address into the network, and finishes a
withdrawal on Ethereum. Both jobs are open to anyone. See
[How to run a relayer](/docs/run-a-relayer).

<span id="oxide-resolver"></span>
**Oxide resolver.** Derives a deposit address for someone who pays your tag from outside zk.money.

<span id="passkey"></span>
**Passkey.** Your zk.money account. It unlocks your signing key, which moves your money, and your
secret key, which reads your balance and activity. See
[Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

<span id="payment-link"></span>
<span id="paylink"></span>
**Paylink.** A web link that carries money. Activity and notifications call it a paylink; the
screen that opens one is titled **Payment link**.

<span id="payment-request"></span>
**Payment request.** An ask for an amount. You share it as a request link, and the person you ask
sees it as a **Payment request**. It carries no money and touches no contract.

<span id="predicate"></span>
**Predicate.** The service that screens Ethereum addresses against a sanctions policy. The check
runs offchain.

<span id="secret-key"></span>
**Secret key.** The key your passkey makes to read your balance and payment history. It cannot
move funds. See [Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

<span id="signing-key"></span>
**Signing key.** Your passkey's own key. It approves every payment and never leaves your passkey.
See [Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

<span id="sweep"></span>
**Sweep.** Moving a deposit from its arrival address into the shared pool.

<span id="swap-escrow"></span>
**Swap escrow.** A single-use contract on Ethereum that takes a withdrawal, swaps or bridges it,
and pays the address the user chose. A relayer runs it, or the user can run it from an Ethereum
wallet.

<span id="tag"></span>
**Tag.** A name you choose. Your tag and your account address are a public pair on Ethereum.

<span id="tip"></span>
**Tip.** The part of a deposit or withdrawal fee that pays whoever sends the Ethereum transaction. A
relayer takes it; do that job yourself and you keep it.
A **Fast** withdrawal adds a separate prover tip, shown on the Speed row, which pays a prover to
prove your withdrawal sooner.

<span id="xmtp"></span>
**XMTP.** The messaging network zk.money uses for payment requests and for finding a contact. It
does not carry payments. A transfer's tag and memo travel on the Aztec Network, inside the
transaction.

<span id="zkmoney"></span>
**zk.money.** The wallet: the web wallet and zk.money Desktop.
