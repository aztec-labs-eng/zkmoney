# Trust and exit

<!-- SOURCE: how-it-works.md and security-and-exit.md, merged. The two pages cover the same ground
in different words. Where both say the same thing I kept one and note which was dropped. Every
sentence is verbatim unless marked. -->

<!-- MERGED opening. how-it-works: "zk.money keeps your money as private notes on the Aztec Network.
Your device holds your keys. No zk.money server holds a key that can move your money. Other parties
can still stop your money, and there are limits on what your money is and how much you can move."
security-and-exit: "This page tells you what zk.money protects, what it does not protect, and how you
take your money out. Read it before you put money in. Some of the limits below have no work-around
today." Kept the second and one sentence of the first. -->
This page tells you what zk.money protects, what it does not protect, and how you take your funds
out. No party in the system can access or spend your funds. Several can refuse to process a
transaction, and there are limits on what your funds are and how much you can move at once.

Read it before you put money in. Some of the limits below have no work-around today.

```text
   your device                operators                    chains
+---------------+     +---------------------+     +--------------------+
| passkey       |     | Oxide enclave       |     | Aztec Network      |
| your keys     |<--->| fee-paying contract |<--->| your private notes |
| private       |     | Oxide relayer       |     +--------------------+
| execution     |     | Oxide resolver      |<--->| Ethereum           |
+---------------+     | Aztec node          |     | portal, registry   |
                      +---------------------+     +--------------------+
```

## What zk.money protects against

No zk.money or Oxide service holds your signing key. Every service in the system can refuse to
participate in your transaction, but no service can move your funds for you.

The contracts on Ethereum cannot be changed once they are deployed. There is no upgrade function.
There is no function that lets any person take your money out of the portal.

The last Ethereum step of a deposit and of a withdrawal is open to everyone. zk.money builds that
transaction for you, and you can send it yourself.

The signing enclave is also open to everyone. Anyone can register an enclave on the portal contract.
See "Every operator stops" under If a zk.money service stops, below.

The public chain does not show your balance. It does not show the amount of a payment inside
zk.money.

The same passkey gives you the same wallet on a different computer. Your accounts do not live in the
browser.

## The parties in the system and what they can do

<!-- SOURCE: how-it-works.md "Who can stop your money", with the matching security-and-exit.md
sentences folded into each party. -->

<!-- FOLDED IN from security-and-exit.md "What we do not protect against": the "every exit"
sentences. The comment sits above the paragraph rather than inside it, because an inline comment
mid-line starts an HTML block and the bold markers after it stop parsing. -->
<!-- CHANGED: the paragraph opened "The enclave is a program in a sealed server", which reads as one
enclave run by one party. Reordered so the open, many-operator nature comes first. -->
**Oxide enclaves.** An enclave is a program running in a sealed server, and it co-signs every token
operation, so each send and each withdrawal needs a signature from one. There is no single enclave
and no privileged operator: the portal on Ethereum registers any enclave that proves it runs the
approved software on AWS Nitro hardware, any number may register, and nobody can stop you
registering yours. You need an AWS account, an Ethereum account with gas, and command-line work, so
it is not a button in the app, and AWS must still attest honestly. zk.money Desktop then points your
wallet at the enclave you name.

**Every exit from the Aztec Network needs a signature from a live enclave registered on the
portal.** That is true for a normal withdrawal, and for all three refund routes that exist after a
freeze. If no registered enclave is running, nobody exits until one runs again.

<!-- CUT: "On iOS, which is not yet released, there is one fee path and no fallback." -->
<!-- CHANGED: "zk.money funds it" read as the zk.money team rather than the system. -->
**The fee-paying contract.** You do not pay network fees inside zk.money. A contract on the network
pays them for you. If that contract runs empty, your transactions stop until it is topped up again,
and you cannot pay a fee out of your own balance instead.

**The Oxide relayer.** It moves a deposit from its arrival address into the network, and finishes a
withdrawal on Ethereum. It can only delay you. Both jobs are open to anyone, and the web wallet
has a button for each. You pay the Ethereum gas and collect the fee the relayer would have taken. A
withdrawal you finish yourself still needs an enclave signature.

**The Oxide resolver.** The resolver derives a deposit address for a person who pays your name from
outside zk.money. Your wallet does not use it; your wallet derives your address on your device. If
the name resolver stops, you can still send that person your raw address from your Receive screen.
It cannot give out a wrong address, because Ethereum checks its proof.

**The Aztec node.** Your wallet reads the network and sends transactions through an Aztec node
hosted by zk.money. If that node is unavailable, your wallet cannot read or send until it uses
another one, and zk.money Desktop lets you enter a different node address.

<!-- CHANGED: source said "Three parties ... our account-service signs your name claim, X lets you
sign in, and Pimlico pays the Ethereum gas." X removed. -->
<!-- CHANGED: was one paragraph running five unrelated parties together. Split into the three groups
it was already making: who can stop a new account, who can stop funds you hold, and the portal
owner. -->
**The rest.** Two parties can stop a new account but not one you already have: the zk.money account
service signs your name claim, and Pimlico pays the Ethereum gas.

Three more can stop funds you already hold. A screening service checks the Ethereum address you
withdraw to; zk.money runs that check before it submits anything, and stops the withdrawal if the
address fails or the service is silent. Oxide's relayer applies the same policy when it finalises
withdrawals. This is a check in the wallet and in the relayer's policy, not in the contracts: the
portal holds no list of addresses, it accepts a signed withdrawal to any address, and anyone can
send that last transaction. The service that publishes the contract addresses can point your wallet
at the wrong contracts, and nothing signs that list today.

<!-- CHECK: "any given Oxide portal" implies more than one can exist, and Limits says a new cap
"needs a new portal contract". Confirm whether a third party can in fact deploy and operate their
own Oxide portal, or whether there is only ever the one. -->
The owner of any given Oxide portal can freeze that portal at any time. A freeze is permanent. It
stops deposits and stops the network from moving, but it does not take your balance: a withdrawal
already in flight still finishes, and a balance left on the Aztec Network comes back through the
refund routes below.

<!-- MERGED: how-it-works.md says "The portal owner has two powers and no more: approve a new
enclave software version, and freeze the portal once, permanently." security-and-exit.md says the
paragraph below. Kept the longer one. -->
The owner of the portal keeps two powers. The owner can approve a new enclave software version, and
the list of approved versions is add-only. The owner can also freeze the portal. A freeze stops
deposits and stops the network from moving. It does not stop money coming out: a withdrawal that
left your balance before the freeze still finishes, and a balance still on the Aztec Network comes
back through three refund routes on the portal: one for your notes, one for a deposit that was
swept but never claimed, and one for a deposit that never arrived. Each needs a proof from your
wallet and an enclave signature, and anyone can send the bundle to Ethereum for you.

<!-- CHANGED: the two source pages called the same contract "the portal" and "the bridge". It is
"the portal" everywhere now. The "Layer 2" / "the Aztec Network" half of this note is resolved too:
the network is "the Aztec Network", and "Layer 2" survives only in the FAQ, where it defines it. -->

## Who can see your money

<!-- SOURCE: how-it-works.md "Who can see your money", verbatim. security-and-exit.md's version of
the enclave paragraph ("The enclave reads your operation in clear text. It sees the amounts, the
notes, and the withdrawal details, and it signs them. The company that runs the machine sees only
encrypted data and message sizes.") is dropped as a duplicate. -->

<!-- CHANGED: the paragraph led with "the enclave sees the whole of each operation", which reads as
though the operator can see and reach your funds. Reordered to lead with the limit. -->
**An enclave reads the details of an operation, and can never spend anything.** Your wallet
encrypts each operation to the enclave, which opens it inside the sealed server only to co-sign it.
It reads the amounts, the recipients and the withdrawal details, and it holds a key of yours that
finds your notes — but it never receives a key that can spend your funds. The company running the
machine around the enclave sees only encrypted bytes and their sizes: not your balance, and not
your payments.

**A payment between two zk.money users is not public.** No amount and no name reaches a public
chain.

**Ethereum is public.** Money enters from an Ethereum address and leaves to an Ethereum address.
Those amounts and addresses are public. The tie between a deposit address and you is not, because
that address comes from a shared secret.

**The tag-to-address link is public.** The AccountRegistry on Ethereum holds your Aztec address,
your Ethereum account address, and a public key. Your tag is stored as a hash, so an address cannot
be turned back into a tag. But anyone who knows or guesses your tag can compute that hash and read
your addresses. Treat your tag as public.

**Your messaging address is public and permanent.** zk.money publishes an XMTP binding on Ethereum
when it creates your account, every time, with no setting to turn it off. You can overwrite the
value, but you cannot erase the history.

**Two services see slightly more than the chain does.** The Aztec node your wallet reads from can
tell that one account is behind a set of note requests, which links those requests to each other.
When someone outside zk.money pays your tag, the resolver sees that sender's network address, your
tag and address, and the amount. Neither one sees your balance, and neither can move anything.

<!-- NEW SECTION. Nothing here is in the source. It turns the facts above into advice. Wording is
mine; cut or rewrite freely. -->
## Keeping your privacy

<!-- CHANGED: the tag bullet read as though a tag exposes your activity. It exposes an address and
nothing else. The Ethereum bullets now say that this is how Ethereum works, rather than reading as a
zk.money shortcoming. -->
What happens inside zk.money is private. What crosses the edge, into and out of Ethereum, is not —
that is true of every Ethereum transaction, and is not particular to zk.money. Nor can anything hide
what you tie together yourself.

- **Your tag is public, and so is the address behind it.** Anyone who knows your tag can look up
  your Aztec address. They cannot see your balance, your payments, or who you pay. But if you pick a
  tag people already associate with you, they can tell the account is yours.
- **Deposits and withdrawals are visible on Ethereum**, like any other Ethereum transaction: the
  address, the amount and the time. If you deposit from an exchange account in your name, that
  exchange knows you funded zk.money. If you withdraw to an address already tied to you, the
  destination is tied to you.
- **A deposit and a withdrawal of the same size, close together, invite a guess** — even though no
  contract links the two.
- **Do not use a deposit address twice.**

<!-- TODO: what the account service keeps from a tag claim, what Pimlico sees, and any server logs
from the web wallet. -->

## What breaks if zk.money is attacked

<!-- SOURCE: how-it-works.md "What breaks if we are attacked", then security-and-exit.md "What a
theft would need" and "The client supply chain". The two pages overlap on the supply chain; both
versions are kept because they say different things. -->

<!-- CHANGED: this section said the same thing twice — "The software you run can change" and
"Whoever controls how the application reaches you could push a bad version" were one idea in two
paragraphs. Merged. CUT: "It is the largest risk on this page, and it cannot be removed." -->
<!-- MOVED to the next section: "The answers to this are the published code, the local copy in
zk.money Desktop, and the open registries above." It introduces the exit routes. -->
**The contracts cannot change.** They are fixed at deployment. Nobody can upgrade them or alter
their rules.

**The software can change.** Whoever controls how zk.money reaches you — the code repository, the
app store account, the web deployment, or the domain — could push a version that asks you to sign
something harmful. A bad version cannot take your key, but you would be signing the transaction
yourself, so fixed contracts do not help. Read what you sign.

Two things already limit that, and both are shipped. zk.money Desktop serves the wallet from your
own computer and points it at any Aztec node, Ethereum endpoint or enclave you name. And every
Ethereum step is open to you: register your own enclave, sweep your own deposit, finish your own
withdrawal. A third is not built — the contracts let you pick your own resolver and relayer, and
zk.money has no setting for either.

<!-- TODO: link the published code, the contract addresses, the approved enclave measurement, and
any audit here. The argument rests on "the published code". -->

**A theft would need two failures at once.** A hostile enclave operator on its own cannot spend your
funds, because your spending key never leaves your device. Taking funds out of the portal needs a
soundness fault in the Aztec Network *and* a compromised enclave at the same time — either AWS
attesting falsely to the software version, or an attacker extracting the enclave's signing key from
the machine.

## If a zk.money service stops

<!-- RENAMED twice: from "Getting your money out", so it does not duplicate Take money out, then
from "Leaving zk.money services", which did not say what the section is for. SOURCE:
security-and-exit.md "Getting your money out". Layers 1 and 2 are TRIMMED to a line each: their full
text is already on Put money in and Take money out. Layers 3 and 4 are verbatim. -->

None of the services above can take your funds, but each one can stop being available. Your way out
does not depend on any of them staying up: the published code, the local copy of the wallet in
zk.money Desktop, and the open registries on Ethereum are what make that true.

Below are the four routes out, easiest first. You only need the next one down if the one above it is
unavailable to you.

### 1. Normal

You start the withdrawal and sign it. An enclave co-signs, and a relayer sends the last transaction
on Ethereum. See [Take money out](/docs/withdraw).

### 2. The relayer stops

You send the last Ethereum transaction yourself. zk.money builds it for you. See "Troubleshooting
failed deposits" on [Put money in](/docs/deposit) and "Troubleshooting failed withdrawals" on
[Take money out](/docs/withdraw).

<!-- CUT from here (now on the guide pages): "The activity list holds an exit for a deposit that
does not move, and an exit for a withdrawal that no relayer finalises. You pay the Ethereum gas. The
tip that the withdrawal offers to the sender is paid to you, because you are the sender. This is in
the web wallet and in zk.money Desktop. The iOS app has the deposit exit only." and the
how-it-works.md "Two things need no operator at all" paragraph. Note: the "Two things" paragraph is
not currently on either guide page verbatim — its content is, in the guide bullets. Restore here if
you want the sentence itself kept. -->

### 3. The zk.money website or app store listing is gone

Use zk.money Desktop. It runs the wallet from your own computer, and it uses the same passkey. It
needs Google Chrome.

zk.money Desktop also has an endpoint settings page. You can point the wallet at a different
Ethereum RPC, a different Aztec node, and a different enclave.

zk.money Desktop is the local exit that you can use today.

<!-- TODO: download link and how to verify the build. -->

### 4. Every operator stops, including every enclave

You register your own enclave. The portal contract accepts a registration from any address.

The contract checks a proof from AWS Nitro Enclaves. The proof must show that the software
measurement of your enclave is one the portal already approves. The contract also refuses debug
mode. So you cannot register modified software, and a hostile operator cannot sign an invalid
operation.

This is real work, and it is not for most people. You need an AWS account and a machine type that
supports Nitro Enclaves. You must build an image that measures to the approved version. You must
send the registration to Ethereum as a set of transactions, because the proof check is too large for
one transaction, and you pay the gas for all of them. Then you point zk.money Desktop at your own
enclave.

No command is published here, because none has yet been run against the build you would register.

## Losing your passkey

<!-- MOVED from security-and-exit.md "What we do not protect against". Kept as its own heading so it
is findable. how-it-works.md's version ("If you lose every device and passkey that can make your
key, the money is gone.") is dropped as a duplicate. -->

**The recovery kit is not built.** There is no date.

**If you lose your passkey, you lose the wallet.** Your key comes from the passkey and from nothing
else. No copy is held anywhere, there is no escrow, and no one can restore your account.
