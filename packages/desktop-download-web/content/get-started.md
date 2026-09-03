# Get started

<!-- SOURCE: guides.md "Your account and your tag" and security-and-exit.md "Keeping your account", merged. Sentences are
verbatim unless marked. -->

Your account is a passkey and a public name.

## Your passkey

A passkey is a credential that your device or your password manager holds, and never gives out. You
unlock it with your face, your fingerprint, a PIN, or a security key.

The wallet computes your master secret key from the passkey, again at each sign-in, and holds it in
memory only. That key controls your money. We never receive it, and we cannot reset it.

If you lose every device and credential that can produce your passkey, you lose the wallet. There is
no escrow and no reset. Read [Trust and exit](/docs/trust-and-exit) before you put money in.

Your passkey provider must support the WebAuthn PRF extension. The wallet asks for it and refuses a
credential that does not give it, because a credential without it makes an account that you cannot
open again. These are known to work: iCloud Keychain, Google Password Manager, 1Password, and a
YubiKey 5.

## Your tag

<!-- CHANGED: the source says "Your tag is your X handle." Tags are now chosen by the user and no
longer tied to X. First two sentences are new wording; the rest is original. -->
Your tag is a name you choose. Some names are reserved, and the wallet refuses them. Your tag and
your account address are a public pair on Ethereum. Treat your tag as public. See
[Trust and exit](/docs/trust-and-exit).

## What you need

- A passkey that supports the WebAuthn PRF extension.
- A first deposit of at least 5 US dollars, plus a one-time tag fee of 10 US dollars.

<!-- CUT: "An X account." -->

## What happens

<!-- CHANGED: steps 1 and 2 in the source were "You type your X handle" and "You sign in with X in a
small window. We verify the handle, and we sign a claim for that handle only." Rewritten without X;
confirm what the account service actually checks now. -->
1. You type the tag you want.
2. We check that the tag is free and not reserved, and we sign a claim for that tag only.
3. You create a passkey. You confirm with your face, your fingerprint, or your key.
4. You make a first deposit of at least 5 US dollars, plus a one-time tag fee of 10 US dollars. You
   pay the Ethereum gas on that deposit. When the deposit is swept, the tag is registered on
   Ethereum, the fee comes out of the deposit, and the rest becomes your balance. A launch promotion
   may waive the fee. The minimum deposit still applies.
5. Your tag becomes active.

**How long it takes** — The claim usually settles in about one minute. The wallet tells you when it
takes longer.

## If it does not work

<!-- CUT: "The X window does not open. Permit windows for this site, then start again." -->
<!-- CHECK: the next bullet came from the X sign-in flow. Confirm it still applies. -->
- You cancel the sign-in, or five minutes pass. Start again.
- <!-- NEW: --> The tag is taken or reserved. Choose another.
- You use a different passkey than the one that started the claim. The wallet refuses it.
- Your claim is still in flight. Deposit addresses become available after it settles.

## Keeping your account

Your master key is calculated from your passkey. Keep the passkey, and you keep the wallet.

Do these things today:

- Make sure your passkey provider syncs your passkey to more than one device.
- Test the sign-in on a second device before you put in a large amount.
- Keep the account of your passkey provider safe. That account is now the root of your wallet.
- Do not delete site data for zk.money in your browser while a deposit is in progress. The web
  wallet keeps deposit records in browser storage. If you delete them, you lose the note secret for
  that deposit.

<!-- NEW: the next paragraph is mine. The source says the wallet follows the passkey and that the
activity list lives in browser storage, but never puts the two together. -->
The same passkey gives you the same wallet on a different computer. Your activity list does not
follow it. The web wallet keeps it in browser storage. Finish a deposit on the browser that started
it, and refund a paylink from the browser that made it.
