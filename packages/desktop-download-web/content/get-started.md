# Get started

You can think of your account as consisting of a passkey and a tag name, like `bob.zk.money`.

## Where to sign up

Open [zk.money](https://zk.money) in the browser you already use. There is nothing to install. The
simplest place to sign up is your phone: its browser, its face or fingerprint unlock, done.

- **On a phone**, use Safari on iPhone or Chrome on Android. Links opened inside another app, such
  as X or Telegram, open in that app's own browser, where passkeys do not work; choose **Open in
  browser** when zk.money asks.
- **On a computer**, Safari, Chrome, Brave, Edge and Firefox all work. Keep your phone nearby: at
  sign-up the passkey is made on your phone through a QR code (or on a security key), so that a lost
  laptop does not mean a lost wallet. Signing in later can use the computer's own copy once your
  passkey has synced to it.
- **Do not start with zk.money Desktop.** It is a fallback that runs the same wallet from your own
  computer if the website is ever down. It needs Google Chrome specifically and has extra steps.
  Sign up on the website first; see [How to run the desktop app](/docs/desktop) only if you need it.

## Passkey

A passkey is a credential that your device or password manager holds. You unlock it with your face,
your fingerprint, a PIN, or a security key. It is what proves the wallet is yours, and it should
never be given out. It gives you two keys, one for your funds and one for your privacy; see
[Your two keys](/docs/passkeys#two-keys).

zk.money works with a passkey saved in iCloud Keychain, Google Password Manager or 1Password, or
kept on a YubiKey 5 security key. [Passkeys](/docs/passkeys) explains how to reach yours on each
device and what to do when it does not work.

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

- A phone that keeps passkeys in iCloud Keychain, Google Password Manager or 1Password, or a YubiKey
  5 security key. See [Which passkeys work](/docs/passkeys#which-passkeys-work).
- Nothing, to sign up. The tag is free and the wallet opens as soon as your passkey exists.
- A first deposit of at least $2 in USDC, USDT or DAI, whenever you are ready. $0.60 of it pays the
  relayer that moves it in and tops up the fee-paying contract, so $2 in DAI leaves you with $1.40.
  USDC and USDT are swapped to DAI on the way in, so the opening balance also moves with the swap
  rate; see [Limits](/docs/limits).

## How to get started

1. Open [zk.money](https://zk.money) and choose **Choose your tag**.
2. Type the tag you want. zk.money tells you at once whether it is free.
3. Create your passkey. On a phone, confirm with your face or fingerprint, or tap your security
   key. On a computer, scan the QR code with your phone and confirm there, or use your security
   key. zk.money does not accept a passkey saved on the computer itself at sign-up.
4. You are in. Your tag is held for seven days, and Home shows "Add funds to keep @tag" until your
   first deposit lands. Sending, receiving to a tag and payment links switch on once it does.
5. When you are ready, choose **Add funds** and send at least $2 in USDC, USDT or DAI to the address
   the wallet shows, paying the Ethereum gas on it. It becomes your balance and activates your tag.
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
- If your passkey is on a security key, keep the key safe. It holds the only copy.
- Test the sign-in on a second device before you put in a large amount.
- Keep your passkey provider account safe. That account is now the root of your wallet.

The same passkey will give you access to the same wallet, and your payment history, on a different
computer. Until your tag is active, a different browser may not find your wallet; see
["No wallet for this passkey"](/docs/passkeys#no-wallet-found).
