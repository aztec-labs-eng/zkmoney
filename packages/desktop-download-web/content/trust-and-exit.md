# Trust and exit

<!-- SOURCE: how-it-works.md and security-and-exit.md, merged. The two pages cover the same ground
in different words. Where both say the same thing I kept one and note which was dropped. Every
sentence is verbatim unless marked. -->

<!-- MERGED opening. how-it-works: "zk.money keeps your money as private notes on the Aztec network.
Your device holds your keys. No zk.money server holds a key that can move your money. Other parties
can still stop your money, and there are limits on what your money is and how much you can move."
security-and-exit: "This page tells you what zk.money protects, what it does not protect, and how you
take your money out. Read it before you put money in. Some of the limits below have no work-around
today." Kept the second and one sentence of the first. -->
This page tells you what zk.money protects, what it does not protect, and how you take your money
out. Other parties can still stop your money, and there are limits on what your money is and how
much you can move.

Read it before you put money in. Some of the limits below have no work-around today.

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

## What we protect against

No zk.money service holds your signing key. No Oxide service holds it either. The signing enclave
never receives it. Every service can refuse to help you. No service can move your money.

The contracts on Ethereum cannot be changed after we deploy them. There is no upgrade function.
There is no function that lets any person take your money out of the bridge.

The last Ethereum step of a deposit and of a withdrawal is open to everyone. The wallet builds that
transaction for you, and you can send it yourself.

The signing enclave is also open to everyone. Anyone can register an enclave on the bridge contract.
See "Every operator stops" under Leaving our services below.

The public chain does not show your balance. It does not show the amount of a payment inside
zk.money.

The same passkey gives you the same wallet on a different computer. Your accounts do not live in the
browser.

## Who can stop your money

<!-- SOURCE: how-it-works.md "Who can stop your money", with the matching security-and-exit.md
sentences folded into each party. -->

**The Oxide enclave.** The enclave is a program in a sealed server. It co-signs every token
operation, so each send and each withdrawal needs its signature. If it refuses, or you cannot reach
it, you cannot send and you cannot withdraw. You cannot move money without an enclave, and you can
be the enclave. The portal on Ethereum registers any enclave that proves it runs the approved
software on AWS Nitro hardware, and any number may register. Nobody can stop you registering yours.
You need an AWS account, an Ethereum account with gas, and command-line work. It is not a button in
the app. The desktop app then points the wallet at your own enclave. AWS must still attest honestly.
<!-- FOLDED IN from security-and-exit.md "What we do not protect against": --> **Every exit from
Layer 2 needs a signature from a live enclave that is registered on the bridge.** This is true for a
normal withdrawal. It is also true for all three refund routes that exist after a freeze. If no
registered enclave runs, nobody exits until one runs again. Anyone can run one, as long as its
software image is on the list the portal already approves. You can be that operator, but it costs
money and work.

**The fee-paying contract, which we operate.** You do not pay network fees. A contract pays them,
and we put money in it. If it runs empty, your transactions stop. You cannot pay your own fee from
your balance. <!-- FOLDED IN from security-and-exit.md: --> On iOS, which is not yet released,
there is one fee path and no fallback. If that service stops, you cannot send a Layer 2 transaction.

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

**The rest.** <!-- CHANGED: source said "Three parties ... our account-service signs your name claim,
X lets you sign in, and Pimlico pays the Ethereum gas." X removed. --> Two parties can stop a new
account but not one you already have: our account-service signs your name claim, and Pimlico pays
the Ethereum gas. Three more can stop
money you already hold. A screening service checks the Ethereum address you withdraw to. The wallet
runs that check before it submits anything, and stops the withdrawal if the address fails or the
service is silent. Oxide's relayer applies the same policy when it finalises withdrawals. This is a
check in the wallet and in the relayer's policy, not in the contracts: the portal holds no list of
addresses, it accepts a signed withdrawal to any address, and anyone can send that last transaction.
The owner of the Oxide portal can freeze it at any time. A freeze is permanent. It stops deposits and
it stops the network from moving, but it does not take your balance: a withdrawal that was already
in flight still finishes, and a balance left on Aztec comes back through the refund routes below.
The service that publishes our contract addresses can point your wallet at the wrong contracts, and
nothing signs that list today.

<!-- MERGED: how-it-works.md says "The portal owner has two powers and no more: approve a new
enclave software version, and freeze the portal once, permanently." security-and-exit.md says the
paragraph below. Kept the longer one. -->
The owner of the bridge contract keeps two powers. The owner can approve a new enclave software
version, and the list of approved versions is add-only. The owner can also freeze the bridge. A
freeze stops deposits and stops the network from moving. It does not stop money coming out: a
withdrawal that left your balance before the freeze still finishes, and a balance still on Aztec
comes back through three refund routes on the portal: one for your notes, one for a deposit that was
swept but never claimed, and one for a deposit that never arrived. Each needs a proof from your
wallet and an enclave signature, and anyone can send the bundle to Ethereum for you.

<!-- NAMING: the two source pages call the same contract "the portal" and "the bridge", and the
same thing "Layer 2" and "the Aztec network". Pick one of each. -->

## Who can see your money

<!-- SOURCE: how-it-works.md "Who can see your money", verbatim. security-and-exit.md's version of
the enclave paragraph ("The enclave reads your operation in clear text. It sees the amounts, the
notes, and the withdrawal details, and it signs them. The company that runs the machine sees only
encrypted data and message sizes.") is dropped as a duplicate. -->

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

<!-- NEW SECTION. Nothing here is in the source. It turns the facts above into advice. Wording is
mine; cut or rewrite freely. -->
## Keeping your privacy

The system hides the inside. It does not hide the edges, and it cannot hide what you tie together
yourself.

- Your tag is public. Anyone who knows or guesses it can find your Aztec address. If you choose a
  tag that people already know you by, they can find your account.
- A deposit is public on Ethereum: the address it came from, the amount, and the time. If you
  deposit from an exchange account in your name, that exchange knows you funded zk.money.
- A withdrawal is public on Ethereum: the address it went to, the amount, and the time. If you
  withdraw to an address that is already tied to you, the destination is tied to you.
- A deposit and a withdrawal of the same amount close together give an observer a guess, even though
  no contract links them.
- Do not use a deposit address twice.

<!-- TODO: what the account service keeps from a tag claim, what Pimlico sees, and any server logs
from the web wallet. -->

## What breaks if we are attacked

<!-- SOURCE: how-it-works.md "What breaks if we are attacked", then security-and-exit.md "What a
theft would need" and "The client supply chain". The two pages overlap on the supply chain; both
versions are kept because they say different things. -->

**The contracts cannot change.** They are fixed at deployment. Nobody can upgrade them or change
their rules.

**The software you run can change.** Whoever holds our code repository, our app store account, our
deployment, or the zk.money domain can push a wallet that asks you to sign something harmful. Fixed
contracts do not stop that, because you sign it yourself. It is the largest risk on this page that
we cannot remove.

Three things reduce it, and two are shipped. The desktop app serves the wallet from your own
computer, and points it at any Aztec node, Ethereum endpoint, or enclave you name. You can act for
yourself on Ethereum: register your own enclave, sweep your own deposit, finish your own withdrawal.
The third is not shipped: the contracts let you pick your own resolver and relayer, and the wallet
has no setting for either.

Whoever controls how the application reaches you could push a bad version. That includes the app
store account, the web deployment, the code repository, and the domain name. A bad version cannot
take your key, but it can ask you to sign a transaction that harms you. Read what you sign.

The answers to this are the published code, the local copy in zk.money Desktop, and the open
registries above. Together they let you leave every service that we run.

<!-- TODO: link the published code, the contract addresses, the approved enclave measurement, and
any audit here. The argument rests on "the published code". -->

**What a theft would need.** A hostile enclave operator alone cannot spend your money. Your spending
key never leaves your device. A theft from the bridge needs two independent failures at the same
time. It needs a soundness fault in the Aztec network. It also needs a compromise of the enclave:
either AWS attests falsely to the software version, or an attacker takes the enclave signing key out
of the machine.

## Leaving our services

<!-- RENAMED from "Getting your money out" so it does not read as a duplicate of Take money out.
SOURCE: security-and-exit.md "Getting your money out". Layers 1 and 2 are TRIMMED to a line each:
their full text is already on Put money in and Take money out, so it is not repeated here. Layers
3 and 4 are verbatim. -->

There are four layers. Each layer needs more work from you than the layer above it.

### 1. Normal

You start the withdrawal and sign it. Our enclave signs it. Our relayer sends the last transaction
on Ethereum. See [Take money out](/docs/withdraw).

### 2. The relayer stops

You send the last Ethereum transaction yourself. The wallet builds it for you. See "If it does not
work" on [Put money in](/docs/deposit) and
[Take money out](/docs/withdraw).

<!-- CUT from here (now on the guide pages): "The activity list holds an exit for a deposit that
does not move, and an exit for a withdrawal that no relayer finalises. You pay the Ethereum gas. The
tip that the withdrawal offers to the sender is paid to you, because you are the sender. This is in
the web wallet and in zk.money Desktop. The iOS app has the deposit exit only." and the
how-it-works.md "Two things need no operator at all" paragraph. Note: the "Two things" paragraph is
not currently on either guide page verbatim — its content is, in the guide bullets. Restore here if
you want the sentence itself kept. -->

### 3. Our website or our app store listing is gone

Use zk.money Desktop. It runs the wallet from your own computer, and it uses the same passkey. It
needs Google Chrome.

zk.money Desktop also has an endpoint settings page. You can point the wallet at a different
Ethereum RPC, a different Aztec node, and a different enclave.

zk.money Desktop is the local exit that you can use today.

<!-- TODO: download link and how to verify the build. -->

### 4. Every operator stops, including our enclave

You register your own enclave. The bridge contract accepts a registration from any address.

The contract checks a proof from AWS Nitro Enclaves. The proof must show that the software
measurement of your enclave is one the bridge already approves. The contract also refuses debug
mode. So you cannot register modified software, and a hostile operator cannot sign an invalid
operation.

This is real work, and it is not for most people. You need an AWS account and a machine type that
supports Nitro Enclaves. You must build an image that measures to the approved version. You must
send the registration to Ethereum as a set of transactions, because the proof check is too large for
one transaction, and you pay the gas for all of them. Then you point zk.money Desktop at your own
enclave.

We do not print a command here, because we do not yet publish one that we have run against the build
you would register.

## Losing your passkey

<!-- MOVED from security-and-exit.md "What we do not protect against". Kept as its own heading so it
is findable. how-it-works.md's version ("If you lose every device and passkey that can make your
key, the money is gone.") is dropped as a duplicate. -->

**The recovery kit is not built.** We give no date.

**If you lose your passkey, you lose the wallet.** Your key comes from the passkey and from nothing
else. We hold no copy. There is no escrow. We cannot restore your account.

## What we are working on

The recovery kit finds your deposit addresses again from your key alone. It scans candidate
addresses on Ethereum for a range of days, and it gives you back the money at any address that
holds money. The mathematics for this is in our code. The application that drives it is not built.
We give no date.

<!-- NEW: the two items below are stated as gaps elsewhere in the source but not listed here. -->
The contracts let you pick your own resolver and relayer, and the wallet has no setting for either.

We do not yet publish a command for registering an enclave that we have run against the build you
would register.
