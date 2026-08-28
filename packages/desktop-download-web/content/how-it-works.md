# How zk.money works

zk.money keeps your money as private notes on the Aztec network. Your device holds your keys. No
zk.money server holds a key that can move your money.

Other parties can still stop your money, and there are limits on what your money is and how much you
can move.

```text
   your device                operators                    chains
+---------------+     +---------------------+     +--------------------+
| passkey       |     | Oxide enclave       |     | Aztec network      |
| your keys     |<--->| fee-paying contract |<--->| your private notes |
| private       |     | Oxide relayer       |     +--------------------+
| execution     |     | Oxide resolver      |<--->| Ethereum           |
+---------------+     | Aztec node          |     | portal, registry   |
                      +---------------------+     +--------------------+
```

## What your money is

The portal holds one token: DAI, a dollar token on Ethereum. You can also deposit USDC or USDT, and
the deposit contract swaps them to DAI on the way in, through Curve. You pay for that swap, and it
sets no price floor, so you take the market price of that moment. A deposit of 100 USDC does not
become 100 units of value. Fixed fees near 0.50 US dollars come out as well. See
[Limits and availability](/docs/limits). Each deposit, each payment and each withdrawal must stay
below 2,583 DAI, and all deposits together share a rate limit. Read [Limits](/docs/limits).

## Who can stop your money

**The Oxide enclave.** The enclave is a program in a sealed server. It co-signs every token
operation, so each send and each withdrawal needs its signature. If it refuses, or you cannot reach
it, you cannot send and you cannot withdraw. You cannot move money without an enclave, and you can
be the enclave. The portal on Ethereum registers any enclave that proves it runs the approved
software on AWS Nitro hardware, and any number may register. Nobody can stop you registering yours.
You need an AWS account, an Ethereum account with gas, and command-line work. It is not a button in
the app. The desktop app then points the wallet at your own enclave. AWS must still attest honestly.

**The fee-paying contract, which we operate.** You do not pay network fees. A contract pays them,
and we put money in it. If it runs empty, your transactions stop. You cannot pay your own fee from
your balance.

**The Oxide relayer.** It moves a deposit from its arrival address into the network, and finishes a
withdrawal on Ethereum. It can only delay you. Both jobs are open to anyone, and the browser wallet
has a button for each. You pay the Ethereum gas and collect the fee the relayer would have taken. A
withdrawal you finish yourself still needs an enclave signature.

**The Oxide resolver.** The resolver derives a deposit address for a person who pays your name from
outside zk.money. Your wallet does not use it; your wallet derives your address on your device. If
the resolver stops, you can still send that person the address from your Receive screen. It cannot
give out a wrong address, because Ethereum checks its proof.

**The Aztec node.** Your wallet reads the network and sends transactions through an Aztec node we
host. If it refuses, nothing moves. The desktop app lets you enter a different node address.

**The rest.** Three parties can stop a new account but not one you already have: our account-service
signs your name claim, X lets you sign in, and Pimlico pays the Ethereum gas. Three more can stop
money you already hold. A screening service checks the Ethereum address you withdraw to; the wallet
stops the withdrawal before it starts if that address fails, or if the service is silent. The owner
of the Oxide portal can freeze it at any time; a freeze is permanent, deposits then stop, and the
refund routes still need an enclave. The service that publishes our contract addresses can point
your wallet at the wrong contracts, and nothing signs that list today.

## Who can see your money

**The enclave sees the whole of each operation you make.** Your wallet encrypts the operation to the
enclave, and it opens the operation in the sealed server. It reads the notes you spend and create,
the amounts, the recipients, and the withdrawal details. It never receives a key that can spend your
money. The company that runs the server around it sees only encrypted bytes and their sizes. The
enclave also holds a key of yours that finds your notes. That key cannot spend money.

**A payment between two zk.money users is not public.** No amount and no name reaches a public
chain.

**Ethereum is public.** Money enters from an Ethereum address and leaves to an Ethereum address.
Those amounts and addresses are public. The tie between a deposit address and you is not, because
that address comes from a shared secret.

**The tag-to-address link is public.** The AccountRegistry on Ethereum holds your Aztec address,
your Ethereum account address, and a public key. Your tag is stored as a hash, so an address cannot
be turned back into a tag. But anyone who knows or guesses your tag can compute that hash and read
your addresses. Treat your tag as public.

**Your messaging address is public and permanent.** The wallet publishes an XMTP binding on Ethereum
when it creates your account, every time, with no setting to turn it off. You can overwrite the
value, but you cannot erase the history.

**Two operators see more than the chain does.** The Aztec node can link transactions from one
account, by the notes your wallet asks about. When a person pays your name from outside zk.money,
the resolver learns that sender's network address, your tag, your Aztec address, and the amount.

## What breaks if we are attacked

**The contracts cannot change.** They are fixed at deployment. Nobody can upgrade them or change
their rules. The portal owner has two powers and no more: approve a new enclave software version,
and freeze the portal once, permanently.

**The software you run can change.** Whoever holds our code repository, our app store account, our
deployment, or the zk.money domain can push a wallet that asks you to sign something harmful. Fixed
contracts do not stop that, because you sign it yourself. It is the largest risk on this page that
we cannot remove.

Three things reduce it, and two are shipped. The desktop app serves the wallet from your own
computer, and points it at any Aztec node, Ethereum endpoint, or enclave you name. You can act for
yourself on Ethereum: register your own enclave, sweep your own deposit, finish your own withdrawal.
The third is not shipped: the contracts let you pick your own resolver and relayer, and the wallet
has no setting for either.

## How you get your money back

**There is no route out of the Aztec network without an enclave.** Every exit needs a signature from
a live registered enclave: the normal withdrawal, and all three refund routes after a portal freeze.
Anyone may register one, so this is work you can do, not permission you wait for.

Two things need no operator at all. If a deposit still sits at its arrival address on Ethereum, you
can pull it back to an address you control with your own key. If a withdrawal is burned and waiting,
you can submit the last Ethereum transaction yourself.

There is no recovery kit today. If you lose every device and passkey that can make your key, the
money is gone. Read [Security and exit](/docs/security-and-exit) for the full answer.

## The parts

**Your device and its passkey.** The passkey makes your master key, and every other key comes from
it. Your notes are read on your own machine.

**The Aztec network.** The private network that holds your notes and your balance.

**The Oxide portal on Ethereum.** It holds the real DAI while the Aztec side holds your private
claim on it.

**The enclave.** The sealed server that co-signs token operations, so the token contract can trust a
statement about notes it cannot read.

**The deposit address (SIPA).** A fresh Ethereum address for money coming in. It shows nothing about
you, and each deposit uses a new one.

**The fee-paying contract.** It pays your network fees, so you never hold gas.
