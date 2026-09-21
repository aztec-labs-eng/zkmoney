# Get started

You can think of your account as consisting of a passkey and a tag name, like `bob.zk.money`.

## Passkey

A passkey is a credential that your device or password manager holds. **Your passkey should never
be given out.** You can unlock your passkey with your face, your fingerprint, a PIN, or a security
key.

zk.money computes your master secret key from your passkey when you sign in, and keeps it in your
browser's storage for that session; signing out removes it. That key derives your addresses and
decrypts your notes. It does not authorise a payment: spending needs your passkey. No one in the
system ever receives your passkey or your master secret key, and no one in the system can reset
either.

If you lose every device and credential that can produce your passkey, you lose the wallet. There is
no escrow and no reset. Read [Trust model](/docs/trust) before you put funds into
zk.money.

Your passkey provider must support the WebAuthn PRF extension. These credential providers support
the WebAuthn PRF extension: iCloud Keychain, Google Password Manager, 1Password, and a YubiKey 5.

## Your tag

Your tag is the name people pay you by, like `bob.zk.money`. You can pick any name that is not
already taken; a small number of well-known names are reserved, and zk.money refuses those.

Claiming a tag records it alongside your account address as a public pair on Ethereum, **although
no one can see the transfers, amounts, or participants in the transactions that occur on the
zk.money system, inside of the Aztec Network.** See [Privacy](/docs/privacy).

## What you need to get started

- A passkey that supports the WebAuthn PRF extension.
- A first deposit of $15 in DAI. The tag costs $4.90, and $0.10 funds the contract that pays your
  network fees, so the remaining $10 opens your balance.
  - Note: the sign-up flow has two ways to avoid the one-time tag price. (1) Prove that you own a
    wallet from the prior zk.money system that sunset in 2024. (2) Get three people to claim
    zk.money tags through your share link. Either one claims your tag for free. A first deposit of
    $5 in DAI is still required: the relayer's $0.50 and the $0.10 come out of it, so $4.40 opens
    your balance.

## How to get started

1. Navigate to the sign-up flow.
2. You type the tag you want.
3. You create a passkey. You confirm with your face, your fingerprint, or your key.
4. You make a first deposit of $15 in DAI, of which $5 is the tag price plus the network funding,
   unless the tag price has been waived by proving ownership of a wallet from the prior zk.money
   system or by three people claiming tags through your share link. You pay the Ethereum gas on that
   deposit. The fees come out of the deposit, and the rest becomes your balance.
5. Your tag becomes active. The claim usually settles in about one minute. The wallet tells you when
   it takes longer.

## Troubleshooting failed sign-ups

If a sign-up does not finish, one of these is usually the cause:

- **You cancelled the sign-in, or about an hour passed.** The claim expires. Start again.
- **The tag is taken or reserved.** zk.money will not issue it. Choose another.
- **You used a different passkey than the one that started the claim.** The claim is bound to the
  passkey that opened it, so zk.money refuses the new one. Start again with the original passkey.
- **Your claim is still in flight.** Deposit addresses become available once it settles.

## Keeping access to your wallet

Your master secret key is computed from your passkey, so keeping your passkey is keeping your
wallet. No one in the system can restore it for you.

Do these things today:

- Make sure your passkey provider syncs your passkey to more than one device.
- Test the sign-in on a second device before you put in a large amount.
- Keep your passkey provider account safe. That account is now the root of your wallet.

The same passkey will give you access to the same wallet on a different computer. Your activity list
does not follow it, because the web wallet keeps it in browser storage.
