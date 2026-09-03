# Get started

<!-- SOURCE: guides.md "Your account and your tag" and security-and-exit.md "Keeping your account",
merged. Sentences are verbatim unless marked. The opening line and the whole Passkey section are
supplied copy. -->

You can think of your account as consisting of a passkey and a tag name, like `bob.zk.money`.

## Passkey

A passkey is a credential that your device or password manager holds. **Your passkey should never
be given out.** You can unlock your passkey with your face, your fingerprint, a PIN, or a security
key.

zk.money computes your master secret key from your passkey at each sign-in and holds it in device
memory only. This key controls your money. No one in the system ever receives your passkey or your
master secret key, and no one in the system can reset either.

If you lose every device and credential that can produce your passkey, you lose the wallet. There is
no escrow and no reset. Read [Trust and exit](/docs/trust-and-exit) before you put funds into
zk.money.

Your passkey provider must support the WebAuthn PRF extension. These credential providers support
the WebAuthn PRF extension: iCloud Keychain, Google Password Manager, 1Password, and a YubiKey 5.

## Your tag

<!-- CHANGED: the source says "Your tag is your X handle." Tags are now chosen by the user and no
longer tied to X. This paragraph is supplied copy. -->
<!-- CHANGED: supplied copy read "refuse them if you attempt to reverse them"; set to "claim". -->
Your tag is a name you choose for your wallet. Some tags are reserved, so zk.money will refuse them
if you attempt to claim them. Your tag and your account address are a public pair on Ethereum. Treat
your tag as public, although no one can see the transfers, amounts, or participants in the zk.money
transactions that occur on the Aztec Network. See [Trust and exit](/docs/trust-and-exit).

## What you need to get started

- A passkey that supports the WebAuthn PRF extension.
- A first deposit of at least 5 US dollars, plus a one-time tag fee of 10 US dollars.
  - Note: the sign-up flow has two ways to avoid the one-time tag fee. (1) Prove that you own a
    wallet from the prior zk.money system that sunset in 2024. (2) Get three people to claim
    zk.money tags through your share link. Either one claims your tag for free. The first deposit of
    at least 5 US dollars is still required.

<!-- CUT: "An X account." -->
<!-- CHECK: the two fee waivers above are supplied copy, unconfirmed. The FAQ's fees entry and step
4 below now state them the same way; all three move together. -->

## How to get started

<!-- CHANGED: steps 1 and 2 in the source were "You type your X handle" and "You sign in with X in a
small window. We verify the handle, and we sign a claim for that handle only." Rewritten without X.
The tag-check-and-claim-signing step is CUT as too much detail for a get-started page; it still
happens, and Trust and exit covers who signs what. -->
<!-- TODO: link "the sign-up flow" in step 1. No URL yet. -->
1. Navigate to the sign-up flow.
2. You type the tag you want.
3. You create a passkey. You confirm with your face, your fingerprint, or your key.
4. You make a first deposit of at least 5 US dollars, plus the one-time tag fee of 10 US dollars,
   unless it has been waived by proving ownership of a wallet from the prior zk.money system or by
   three people claiming tags through your share link. You pay the Ethereum gas on that deposit.
   The fee comes out of the deposit, and the rest becomes your balance.
5. Your tag becomes active. The claim usually settles in about one minute. The wallet tells you when
   it takes longer.

## Troubleshooting failed sign-ups

<!-- CUT: "The X window does not open. Permit windows for this site, then start again." -->
<!-- CHECK, first bullet: the five-minute window came from the X sign-in flow. Confirm it still
applies, and that "the claim expires" is the right reason. -->
<!-- NEW, second bullet. -->
If a sign-up does not finish, one of these is usually the cause:

- **You cancelled the sign-in, or five minutes passed.** The claim expires. Start again.
- **The tag is taken or reserved.** zk.money will not issue it. Choose another.
- **You used a different passkey than the one that started the claim.** The claim is bound to the
  passkey that opened it, so zk.money refuses the new one. Start again with the original passkey.
- **Your claim is still in flight.** Deposit addresses are derived from a settled claim, so they
  become available once it settles.

## Keeping access to your wallet

Your master secret key is computed from your passkey, so keeping your passkey is keeping your
wallet. No one in the system can restore it for you.

Do these things today:

- Make sure your passkey provider syncs your passkey to more than one device.
- Test the sign-in on a second device before you put in a large amount.
- Keep your passkey provider account safe. That account is now the root of your wallet.
- Do not delete site data for zk.money in your browser while a deposit is in progress. The web
  wallet keeps deposit records in browser storage. If you delete them, you lose the note secret for
  that deposit.

<!-- NEW: the next paragraph is mine. The source says the wallet follows the passkey and that the
activity list lives in browser storage, but never puts the two together. -->
The same passkey will give you access to the same wallet on a different computer. Your activity list
does not follow it, because the web wallet keeps it in browser storage. Finish a deposit on the
browser that started it, and refund a paylink from the browser that made it.
