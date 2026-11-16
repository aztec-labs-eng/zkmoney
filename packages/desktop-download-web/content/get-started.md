# Get started

You can think of your account as consisting of a passkey and a tag name, like `bob.zk.money`.

## Passkey

A passkey is a credential that your device or password manager holds. You unlock it with your face,
your fingerprint, a PIN, or a security key. It is what proves the wallet is yours, and it should
never be given out. It gives you two keys, one for your funds and one for your privacy; see
[Your two keys](/docs/passkeys#two-keys).

zk.money works with a passkey saved in iCloud Keychain, Google Password Manager or 1Password, in
Samsung Pass when you sign up on a Samsung Galaxy phone, or kept on a YubiKey 5, Trezor or Ledger
security key. [Passkeys](/docs/passkeys) explains how to reach yours on each device and what to do
when it does not work.

If you lose every device and credential that can produce your passkey, you lose the wallet. There is
no escrow and no reset. Read [Trust model](/docs/trust) before you put funds into zk.money.

## Your tag

Your tag is the name people pay you by, like `bob.zk.money`. You can pick any name that is not
already taken. A small number of names are reserved; see below.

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

- A place to keep your passkey: iCloud Keychain, Google Password Manager or 1Password, Samsung Pass
  on a Galaxy phone (sign up on the phone), or a YubiKey 5, Trezor or Ledger security
  key. A computer can save it in its own password manager, on your phone, or on a security key. See
  [Which passkeys work](/docs/passkeys#which-passkeys-work).
- A first deposit of at least $10 in USDC, USDT or DAI. Claiming a tag costs $5, and you'll pay
  $0.60 in fees to cover registration, so $10 in DAI leaves you with $4.40. USDC and USDT are
  swapped to DAI on the way in, so the opening balance also moves with the swap rate; see
  [Limits](/docs/limits).
- The sign-up flow has two ways to waive the $5 tag fee. With it waived, a first deposit of at
  least $5 is still required, and you'll pay $0.60 in fees to cover registration, so $5 in DAI
  leaves you with $4.40.
  1. Prove that you own a wallet from the prior zk.money system that sunset in 2024.
  2. Get one person to claim a zk.money tag through your share link.

## How to get started

1. Navigate to the sign-up flow.
2. You type the tag you want.
3. You create a passkey. On a computer, zk.money asks where the passkey should live: this computer's
   password manager (Google Password Manager in Chrome, Apple Passwords on a Mac on macOS 15 or
   later, or 1Password), your phone through a QR code, or a security key. See
   [Reaching your passkey](/docs/passkeys#reaching-your-passkey). On a phone, you confirm with your
   face or fingerprint, or tap your security key.
4. You send a first deposit of at least $10 in USDC, USDT or DAI, and pay the Ethereum gas on it.
   $5.60 of it covers the tag and the fees, so $10 leaves you with $4.40. If your tag fee is waived,
   zk.money asks for $5 instead.
5. Your tag becomes active. The claim usually settles in about one minute. zk.money tells you when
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
- If your passkey is on a security key, keep the key safe. It holds the only copy.
- Test the sign-in on a second device before you put in a large amount.
- Keep your passkey provider account safe. That account is now the root of your wallet.

The same passkey will give you access to the same wallet, and your payment history, on a different
computer. Until your tag is active, a different browser may not find your wallet; see
["No wallet for this passkey"](/docs/passkeys#no-wallet-found).

## <span id="home-screen"></span>zk.money on your iPhone's Home Screen

You can add zk.money to your iPhone's Home Screen, and it opens like an app, without Safari's
toolbars. In Safari, open zk.money, tap Share, then **Add to Home Screen**. If Safari offers
**Open as Web App**, leave it on. The app keeps its own data, apart from Safari's, so sign in with
your passkey the first time you open it.
