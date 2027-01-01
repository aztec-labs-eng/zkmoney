# Get started

Your zk.money account has two parts: a passkey and a tag, like `bob.zk.money`.

## Passkey

A passkey is a credential that your device or password manager holds. You unlock it with your face,
your fingerprint, a PIN or a security key. It proves the wallet is yours. It approves your payments
and lets you read your balance. See
[Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

Most password managers and security keys can hold your passkey. See
[Supported passkey managers](/docs/passkeys#which-passkeys-work).

If you lose your passkey and have no [backup passkey](/docs/passkeys#backup-passkeys), you lose the
wallet. As a fully non-custodial wallet, there is no escrow of your keys and no ability to reset
access.

## Your tag

Your tag is the name people pay you by, like `bob.zk.money`. zk.money starts you with a random tag,
which is free. You can keep it, shuffle it for another, or choose any name that is not already
taken.

Your tag is public, but it does not show your balance or payments. The deposit that registers your
tag is public on Ethereum. See [Privacy](/docs/privacy).

## Sign up

You need a passkey manager and a first deposit in USDC, USDT or DAI on Ethereum.

1. Open the sign-up flow. zk.money gives you a random tag. Keep it, tap **Shuffle tag** for another,
   or choose your own.
2. Create your passkey. On a computer, you can save it in the computer's password manager, on your
   phone through a QR code, or on a security key. See
   [Reaching your passkey](/docs/passkeys#reaching-your-passkey).
3. Add a [backup passkey](/docs/passkeys#backup-passkeys). It is optional, and free at this step.
4. Wait a minute or two for your deposit address. Keep zk.money open until your tag is active.
5. Send your first deposit and pay the Ethereum network fee. The deposit is $1 if you keep a random
   tag, or $5 if you choose your own. Part of the deposit pays the registration fee, and the rest
   becomes your opening balance. The deposit screen shows the breakdown before you send. See
   [Fees](/docs/fees).
6. Your tag becomes active, usually in about one minute.

If you were a user of the prior zk.money, which [sunset in
2024](https://medium.com/aztec-protocol/sunsetting-aztec-connect-a786edce5cae), verify your old
wallet at sign-up to choose your own tag for free.

## Troubleshooting sign-up

- **You closed zk.money before your deposit arrived.** This is the most common reason a deposit
  looks stuck. Open zk.money and sign in with the same passkey. zk.money finds the deposit
  and asks a relayer to move the deposit into your balance.
- **About an hour passed.** zk.money holds your tag for about an hour. After that, someone else can
  claim it. Start again.
- **The tag is taken or reserved.** Choose another.
- **zk.money refused your passkey.** Use the passkey you started sign-up with. For other errors, see
  [Problems at sign-up](/docs/passkey-troubleshooting#sign-up-problems).

For problems signing in, see [Problems at sign-in](/docs/passkey-troubleshooting#sign-in-problems).

## Keeping access to your wallet

- Add a backup passkey. Keep it somewhere other than your first passkey. This matters most when
  your passkey is on a security key, which holds its only copy. A backup is free during sign-up.
  Adding one later costs a network fee and moves your account to a new address, but your tag stays
  the same. See [Backup passkeys](/docs/passkeys#backup-passkeys).
- Check your protection. **Settings** > **Passkeys** rates your account Poor, Good or Excellent.
  A backup passkey makes it Excellent.
- Sync your passkey to more than one device, and keep your passkey provider account safe.
- Test signing in on a second device before you put in a large amount.

Until your tag is active, a different browser may not find your wallet. See
["No wallet for this passkey"](/docs/passkey-troubleshooting#no-wallet-found).
