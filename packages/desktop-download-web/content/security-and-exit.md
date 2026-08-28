# Security and exit

This page tells you what zk.money protects, what it does not protect, and how you take your money
out.

Read it before you put money in. Some of the limits below have no work-around today.

## What we protect against

No zk.money service holds your signing key. No Oxide service holds it either. The signing enclave
never receives it. Every service can refuse to help you. No service can move your money.

The contracts on Ethereum cannot be changed after we deploy them. There is no upgrade function.
There is no function that lets any person take your money out of the bridge.

The last Ethereum step of a deposit and of a withdrawal is open to everyone. The wallet builds that
transaction for you, and you can send it yourself.

The signing enclave is also open to everyone. Anyone can register an enclave on the bridge contract.
See "Every operator stops" below.

The public chain does not show your balance. It does not show the amount of a payment inside
zk.money.

The same passkey gives you the same wallet on a different computer. Your accounts do not live in the
browser.

## What we do not protect against

**Every exit from Layer 2 needs a signature from a live enclave that is registered on the bridge.**
This is true for a normal withdrawal. It is also true for all three refund routes that exist after a
freeze. If no registered enclave runs, nobody exits until one runs again. You can be that operator,
but it costs money and work.

**The enclave reads your operation in clear text.** It sees the amounts, the notes, and the
withdrawal details, and it signs them. The company that runs the machine sees only encrypted data
and message sizes.

**The recovery kit is not built.** We give no date.

**If you lose your passkey, you lose the wallet.** Your key comes from the passkey and from nothing
else. We hold no copy. There is no escrow. We cannot restore your account.

The owner of the bridge contract keeps two powers. The owner can approve a new enclave software
version, and the list of approved versions is add-only. The owner can also freeze the bridge. A
freeze stops normal operation, and the refund routes that follow it need an enclave signature in the
same way.

Every Layer 2 transaction needs a fee-paying contract. On iOS there is one fee path and no fallback.
If that service stops, you cannot send a Layer 2 transaction.

## Keeping your account

Your master key is calculated from your passkey. Keep the passkey, and you keep the wallet.

Your passkey provider must support the WebAuthn PRF extension. The wallet asks for it and refuses a
credential that does not give it, because a credential without it makes an account that you cannot
open again. These are known to work: iCloud Keychain, Google Password Manager, 1Password, and a
YubiKey 5.

Do these things today:

- Make sure your passkey provider syncs your passkey to more than one device.
- Test the sign-in on a second device before you put in a large amount.
- Keep the account of your passkey provider safe. That account is now the root of your wallet.
- Do not delete site data for zk.money in your browser while a deposit is in progress. The web
  wallet keeps deposit records in browser storage. If you delete them, you lose the note secret for
  that deposit.

## Getting your money out

There are four layers. Each layer needs more work from you than the layer above it.

### 1. Normal

You start the withdrawal and sign it. The wallet sends it to Layer 2. Our enclave signs it. Our
relayer sends the last transaction on Ethereum. You do nothing more.

### 2. The relayer stops

You send the last Ethereum transaction yourself. The wallet builds it for you.

The activity list holds an exit for a deposit that does not move, and an exit for a withdrawal that
no relayer finalises. You pay the Ethereum gas. The tip that the withdrawal offers to the sender is
paid to you, because you are the sender.

This is in the web wallet and in zk.money Desktop. The iOS app has the deposit exit only.

### 3. Our website or our app store listing is gone

Use zk.money Desktop. It runs the wallet from your own computer, and it uses the same passkey. It
needs Google Chrome. See [How it works](/docs/how-it-works).

zk.money Desktop also has an endpoint settings page. You can point the wallet at a different
Ethereum RPC, a different Aztec node, and a different enclave.

zk.money Desktop is the local exit that you can use today.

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

## What a theft would need

A hostile enclave operator alone cannot spend your money. Your spending key never leaves your
device.

A theft from the bridge needs two independent failures at the same time. It needs a soundness fault
in the Aztec network. It also needs a compromise of the enclave: either AWS attests falsely to the
software version, or an attacker takes the enclave signing key out of the machine.

## The client supply chain

The contracts are fixed. The application that you run is not.

Whoever controls how the application reaches you could push a bad version. That includes the app
store account, the web deployment, the code repository, and the domain name. A bad version cannot
take your key, but it can ask you to sign a transaction that harms you. Read what you sign.

The answers to this are the published code, the local copy in zk.money Desktop, and the open
registries above. Together they let you leave every service that we run.

## What we are working on

The recovery kit finds your deposit addresses again from your key alone. It scans candidate
addresses on Ethereum for a range of days, and it gives you back the money at any address that holds
money. The mathematics for this is in our code. The application that drives it is not built. We give
no date.
