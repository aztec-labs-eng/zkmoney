# Get started

Your zk.money account has two parts: a passkey and a tag, like `bob.zk.money`.

## Passkey

A passkey is a credential that your device or password manager holds. You unlock it with your face,
your fingerprint, a PIN or a security key. It proves the wallet is yours. It unlocks a signing key
for your funds and a secret key for your privacy; see
[Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

Most password managers and security keys can hold your passkey. See
[Supported passkey managers](/docs/passkeys#which-passkeys-work).

If you lose your passkey and have no [backup passkey](/docs/passkeys#backup-passkeys), you lose the
wallet. There is no escrow and no reset.

## Your tag

Your tag is the name people pay you by, like `bob.zk.money`. zk.money starts you with a random tag,
which is free. You can keep it, shuffle it for another, or choose any name that is not already
taken.

Anyone who knows your tag can look up your wallet address on Ethereum, but not your balance. See
[Privacy](/docs/privacy) for what the deposit that registers your tag reveals.

## <span id="reserved-names"></span>Reserved names

A small number of names are reserved, and the sign-up flow will not issue them. To claim a reserved
name, message [@zk_money](https://x.com/zk_money) on X from the account whose handle exactly matches
it. If it matches, you will be sent a claim link. Every other tag is first come, first served.

## Sign up

You need a passkey manager and a first deposit in USDC, USDT or DAI on Ethereum.

1. Open the sign-up flow. zk.money gives you a random tag. Keep it, tap **Shuffle tag** for another,
   or choose your own.
2. Create your passkey. On a computer, you can save it in the computer's password manager, on your
   phone through a QR code, or on a security key. See
   [Reaching your passkey](/docs/passkeys#reaching-your-passkey).
3. Add a [backup passkey](/docs/passkeys#backup-passkeys). It is optional, and free at this step.
4. Keep zk.money open while it publishes your deposit address. Relayers need it to move your
   deposit.
5. Send your first deposit and pay the Ethereum network fee. A random tag needs $1, and a tag you
   choose needs $5. Most of it becomes your opening balance. The deposit screen shows the breakdown
   before you send. See [Limits](/docs/limits).
6. Your tag becomes active, usually in about one minute.

If you used the earlier zk.money that closed in 2024, verify your old wallet at sign-up to choose
your own tag for free.

## Troubleshooting sign-up

- **You closed zk.money before your deposit address was published.** This is the most common reason
  a deposit looks stuck. Open zk.money and sign in with the same passkey. It tries to publish the
  address again.
- **About an hour passed.** zk.money holds your tag for about an hour. After that, someone else can
  claim it. Start again.
- **The tag is taken or reserved.** Choose another, or see [Reserved names](#reserved-names).
- **zk.money refused your passkey.** Use the passkey you started sign-up with. For other errors, see
  [Problems at sign-up](/docs/passkeys#sign-up-problems).

For problems signing in, see [Problems at sign-in](/docs/passkeys#sign-in-problems).

## Keeping access to your wallet

Keeping your passkey is keeping your wallet. No one can restore it for you.

- **Add a backup passkey.** Keep it somewhere other than your first passkey. This matters most when
  your passkey is on a security key, which holds its only copy. A backup is free during sign-up.
  Adding one later costs a network fee and moves your account to a new address, but your tag stays
  the same. See [Backup passkeys](/docs/passkeys#backup-passkeys).
- **Check your protection.** **Settings** > **Passkeys** rates your account Poor, Good or Excellent.
  A backup passkey makes it Excellent.
- **Sync your passkey** to more than one device, and keep your passkey provider account safe.
- **Test signing in on a second device** before you put in a large amount.

Until your tag is active, a different browser may not find your wallet; see
["No wallet for this passkey"](/docs/passkeys#no-wallet-found).
