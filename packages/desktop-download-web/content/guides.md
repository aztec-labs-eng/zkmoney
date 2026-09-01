# Using zk.money

This page explains the five things you do with zk.money: make an account, put money in, send money,
take money out, and pay a person who has no wallet.

Your money is held as one token, DAI. [How zk.money works](/docs/how-it-works) names every party
that can stop it and says what each one can see. [Limits](/docs/limits) lists the caps and the fees.

## 1. Your account and your tag

Your account is a passkey and a public name.

A passkey is a credential that your device or your password manager holds, and never gives out. You
unlock it with your face, your fingerprint, a PIN, or a security key.

The wallet computes your master secret key from the passkey, again at each sign-in, and holds it in
memory only. That key controls your money. We never receive it, and we cannot reset it.

Your tag is your X handle. Your tag and your account address are a public pair on Ethereum. Treat
your tag as public.

**What you need**

- An X account.
- A passkey that supports the WebAuthn PRF extension. iCloud Keychain, Google Password Manager,
  1Password and a YubiKey 5 are known to work. The wallet refuses a credential that does not give
  the extension.

**What happens**

1. You type your X handle.
2. You sign in with X in a small window. We verify the handle, and we sign a claim for that handle
   only.
3. You create a passkey. You confirm with your face, your fingerprint, or your key.
4. We pay to register the tag on Ethereum. You pay no Ethereum gas.
5. Your tag becomes active.

**How long it takes** — The claim usually settles in about one minute. The wallet tells you when it
takes longer.

**If it does not work**

- The X window does not open. Permit windows for this site, then start again.
- You cancel the sign-in, or five minutes pass. Start again.
- You use a different passkey than the one that started the claim. The wallet refuses it.
- Your claim is still in flight. Deposit addresses become available after it settles.

If you lose every device and credential that can produce your passkey, you lose the wallet. There is
no escrow and no reset. Read [Security and exit](/docs/security-and-exit) before you put money in.

## What you pay

You pay no network fee on Aztec. A contract pays it, and we put the money in that contract.

The meter is 100 sponsored transactions a day. A payment, a withdrawal, a paylink and a cancel each
use one. The count fills again 24 hours after it last filled.

Free fees are a promotion for the first months. After it, we plan an annual subscription that keeps
your tag and includes the fees. That subscription is not built, and it has no price yet.

Sponsorship also stops while the Aztec network fee is above the price the contract will pay.

## 2. Put money in

You send a dollar token on Ethereum to a new address that only you can compute.

**What you need**

- An active tag.
- USDC, USDT or DAI on Ethereum, in a wallet you control.
- Ether in that wallet, for gas.

**What happens**

1. You open the deposit screen. Your device computes a new deposit address, and asks no server for
   it.
2. The wallet publishes the address on the Aztec network, so a relayer knows to watch it.
3. The wallet shows the deposit fee.
4. You send the token to the address, one time, from your Ethereum wallet.
5. Oxide's relayer deploys the address and moves the money into the shared pool. Oxide pays the
   Ethereum gas.
6. The pool exchanges USDC or USDT for DAI through Curve. You pay that exchange, at the price of
   that moment, so 100 USDC does not become 100 DAI.
7. The wallet records the deposit. The money is not spendable until the message from Ethereum
   settles on Aztec. Your balance goes up then.

Two fixed amounts also come out of a deposit. One pays the relayer that moves it, and one funds the
contract that pays your network fees. Each is 0.25 in the deposited token, so about 0.50 US dollars
leaves a deposit. The deposit screen shows both as one number before you send.

Each deposit must stay below 2,583 DAI, which is about 2,500 US dollars. All deposits share one
daily limit as well, so a deposit can fail because other people filled it first. It fills again over
time. Read [Limits](/docs/limits).

Each visit to the deposit screen makes a new address. Do not save one, and do not use one twice: a
second payment lowers your privacy, and the wallet may not be able to move it.

Send only USDC, USDT or DAI, on Ethereum. Any other token stays at the address, and you recover it
by hand.

**How long it takes** — We do not publish a figure yet. The wallet treats a deposit as late after 30
minutes, and then offers the exits below.

**If it does not work**

- No relayer moves the money. After 30 minutes the wallet offers "Sweep now". You send that
  transaction from your own Ethereum wallet and pay the gas. The pool tip goes to you.
- The amount is at or below the deposit fee, or above the cap, or the address was used before. The
  wallet marks the deposit recoverable, and you send the money back out to an Ethereum address that
  you name.

Both exits need your own Ethereum wallet and Ether for gas.

## 3. Send money

You send to a tag, and the payment moves privately on the Aztec network.

**What you need**

- A balance.
- The tag of the other person, who must hold one on the same network.

**What happens**

1. You enter the tag and the amount. You can add a short note.
2. The wallet reads the registry on Ethereum and finds the account for that tag.
3. The Oxide enclave co-signs. Your device computes the proof, and you confirm with your passkey.
4. The wallet submits the transaction.
5. The wallet sends the other person a message over a messaging network. The message carries your
   tag, your note, and where to find the payment.

The other person does not need to be online when you send. Their wallet needs that message once,
because it is how their wallet learns where to look. Later payments from you arrive without it. The
money is theirs either way, and their wallet checks the network before it shows the payment.

Each payment must stay below the same cap.

**How long it takes** — The proof takes about one minute on a normal computer.

**If it does not work**

- The tag does not resolve. Check the spelling.
- The enclave or the proof fails. The wallet shows an error you can report. Try again.
- The fee-paying contract is empty. Payments stop until it is filled again.

### Payment requests

A request asks a person for an amount. It carries no money and touches no contract. You send it to a
contact over the same messaging network, and they answer it with a normal payment, or they decline
it.

### Cancel a payment that is stuck

The iPhone app can cancel a transaction that takes too long. The browser wallet cannot do this
today.

Cancel sends a second transaction with the same number as the first, and the network accepts one of
the two only. The first can still land, and the app tells you which one did.

## 4. Take money out

You destroy the amount on Aztec, and somebody releases the same amount on Ethereum.

A withdrawal needs a signature from a live Oxide enclave. Without that signature, the wallet cannot
start one. See [How zk.money works](/docs/how-it-works).

**What you need**

- An Ethereum address for the money, and an amount above the deductions below and below the cap in
  section 2.

**What comes out of the amount you withdraw**

- A tip of 0.1 DAI pays whoever sends the last Ethereum transaction. Anybody may do that job, and
  nobody must.
- A second tip pays for a faster proof, and cuts the wait from about 50 minutes to about 3 minutes.
  The wallet does not offer it: every withdrawal it makes sets this tip to zero and takes the slow
  path.
- The portal keeps about 0.25 DAI for the contract that pays your network fees.

The address you name receives what is left.

**What happens**

1. You enter the Ethereum address and the amount.
2. Predicate screens the address. A blocked address stops the withdrawal here, before anything
   moves.
3. The Oxide enclave co-signs. Your device computes the proof, and you confirm with your passkey.
4. The amount leaves your balance on Aztec.
5. The Aztec network proves the block on Ethereum.
6. Oxide's relayer sends the transaction that releases the money to your address, and takes the tip.

**How long it takes** — The wallet quotes about one hour after the proof, and says so when a stage
takes longer than that.

**If it does not work**

- Predicate blocks the address, or cannot answer. The wallet refuses the withdrawal, and nothing
  leaves your balance.
- Nobody takes the release job. The money waits on Ethereum. After one hour the wallet offers to
  send that last transaction yourself, with your own gas, and you keep the tip. Step 4 fixes the
  address, so nobody can send the money elsewhere.
- Your amount is at or below the deductions. The transaction fails, and the wallet does not stop it
  before it sends.

## 5. Pay someone who has no wallet

A paylink is a web link that carries a payment.

There are two kinds. An open link pays whoever opens it. An email link pays only the person who
signs in to Google with the address you name. Their browser makes a zero-knowledge proof of that
address, so the address stays off the chain.

Whoever holds an open link holds the money. Treat an open link like cash, and send it over a channel
you trust.

**What you need**

- A balance.
- The Google address of the other person, for an email link.
- A claim window. The default is 30 days.

**What happens**

1. You choose the amount, the window, and, for an email link, the address.
2. You confirm with your passkey. The money moves into an escrow on Aztec.
3. The wallet shows the link after the transaction lands, and you send it.
4. The other person opens it. They need a zk.money account to claim, so a new person makes one
   first. An email link also asks them to sign in with Google.
5. The money lands in their private balance.

Everything the link carries sits after the `#` in the address, which a web server never receives. No
server sees it.

**How long it takes** — Creating a link and claiming one each need a proof of about one minute. An
email claim also downloads a large proving file the first time, so a slow connection makes it
slower.

**Refunds**

- An open link that nobody claimed: cancel it from your activity list, and the money returns to you.
  The holder can still claim while you do this, and the first transaction wins.
- An email link that nobody claimed: reclaim it from your activity list after the window closes.
- An open link that passes the end of its window: the wallet cannot return the money. Cancel an open
  link before its window closes.

The wallet keeps what a refund needs in its activity list, on the browser that holds that list.

**If it does not work**

- The claimer signs in with a different address than the one you named. The wallet refuses the
  claim.
- The proving file does not load. The claim cannot finish. Try again on a better connection.
