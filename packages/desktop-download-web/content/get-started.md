# Get started

You can think of your account as consisting of a passkey and a tag name, like `bob.zk.money`.

## Passkey

A passkey is a credential that your device or password manager holds. You unlock it with your face,
your fingerprint, a PIN, or a security key. It is what proves the wallet is yours, and it should
never be given out. It unlocks a signing key for your money and a secret key for your privacy; see
[Signing key and secret key](/docs/passkeys#signing-and-secret-keys).

zk.money works with a passkey saved in Apple Passwords, Google Password Manager, 1Password or
Proton Pass, in Windows Hello on Windows 11, in Samsung Pass when you sign up on a Samsung Galaxy
phone, or kept on a YubiKey 5, Trezor or Ledger security key. [Passkeys](/docs/passkeys) explains how to reach yours on each device and what to do
when it does not work.

If you lose your passkey and have no [backup passkey](/docs/passkeys#backup-passkeys), you lose the wallet. There is no escrow and no reset. Read [Trust model](/docs/trust) before you put funds into zk.money.

## Your tag

Your tag is the name people pay you by, like `bob.zk.money`. zk.money starts you with a random
tag, which is free. You can keep it, shuffle it for another, or choose any name that is not already
taken. A small number of names are reserved; see below.

Claiming a tag records it alongside your account address as a public pair on Ethereum, **although
no one can see the transfers, amounts, or participants in the transactions that occur on the
zk.money system, inside of the Aztec Network.** See [Privacy](/docs/privacy).

## Reserved names

A small number of names are reserved by the zk.money team, and the sign-up flow will not issue
them. If you type one, zk.money tells you it is reserved.

A reserved name can be claimed only by messaging the zk.money account on X,
[@zk_money](https://x.com/zk_money), from the X account whose handle exactly matches the reserved
tag. If the handle matches, you will be sent a claim link for that tag.

Reserved names are the only exception. Every other tag is first come, first served; see
[Trust model](/docs/trust).

## What you need to get started

- A place to keep your passkey: Apple Passwords, Google Password Manager, 1Password or Proton Pass,
  Windows Hello on Windows 11, Samsung Pass on a Galaxy phone (sign up on the phone), or a YubiKey 5,
  Trezor or Ledger security key. A computer can save it in its own password manager, on your phone, or on a security key. See
  [Which passkeys work](/docs/passkeys#which-passkeys-work).
- A first deposit in USDC, USDT or DAI. For the random tag zk.money gives you, the tag is free
  and zk.money asks for $1: $0.50 is network funding and the rest is your opening balance. To choose
  your own tag and pay for it, zk.money asks for $5, which covers the tag price, the $0.50 network
  funding and your opening balance. USDC and USDT are swapped to DAI on the way in, so the opening
  balance also moves with the swap rate; see [Limits](/docs/limits).
- Choosing your own tag is free in two cases:
  1. You prove that you own a wallet from the prior zk.money system that sunset in 2024.
  2. One person claims a zk.money tag through your invite link.
## How to get started

1. Navigate to the sign-up flow.
2. zk.money gives you a random tag. Keep it, tap **Shuffle tag** for another, or choose your own.
3. You create a passkey. On a computer, zk.money asks where the passkey should live: this computer's
   password manager (Google Password Manager in Chrome, Apple Passwords on a Mac on macOS 15 or
   later, or 1Password), your phone through a QR code, or a security key. See
   [Reaching your passkey](/docs/passkeys#reaching-your-passkey). On a phone, you confirm with your
   face or fingerprint, or tap your security key.
4. zk.money offers a [backup passkey](/docs/passkeys#backup-passkeys): a second passkey, saved somewhere else, that also opens your wallet. It is free now and has a fee later. You can skip it.
5. You send the first deposit zk.money asks for, in USDC, USDT or DAI, and pay the Ethereum
   network fee on it. Before you send, the deposit screen shows what it covers: the tag price
   (**Waived** for a free tag), the network funding and your opening balance.
6. Your tag becomes active. The claim usually settles in about one minute. zk.money tells you when
   it takes longer.

## Troubleshooting failed sign-ups

If a sign-up does not finish, one of these is usually the cause:

- **You canceled the sign-in, or about an hour passed.** The claim expires. Start again.
- **The tag is taken.** Someone claimed it first. Choose another.
- **The tag is reserved.** zk.money will not issue it in sign-up. If it matches your X handle, see
  Reserved names above; otherwise choose another.
- **You used a different passkey than the one that started the claim.** The claim is bound to the
  passkey that opened it, so zk.money refuses the new one. Start again with the original passkey.
- **Your claim is still in flight.** Deposit addresses become available once it settles.
- **zk.money refused your passkey.** See [Problems at sign-up](/docs/passkeys#sign-up-problems).

For problems signing in, see [Problems at sign-in](/docs/passkeys#sign-in-problems).

## Keeping access to your wallet

Keeping your passkey is keeping your wallet. No one in the system can restore it for you.

Do these things today:

- Make sure your passkey provider syncs your passkey to more than one device.
- Add a [backup passkey](/docs/passkeys#backup-passkeys), kept somewhere other than your first one. This matters most when your passkey is on a security key, which holds its only copy.
- Test the sign-in on a second device before you put in a large amount.
- Keep your passkey provider account safe. That account is now the root of your wallet.

The same passkey will give you access to the same wallet, and your payment history, on a different
computer. Until your tag is active, a different browser may not find your wallet; see
["No wallet for this passkey"](/docs/passkeys#no-wallet-found).
