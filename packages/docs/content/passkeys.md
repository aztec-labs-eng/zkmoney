# Passkeys

Your passkey is your zk.money account. This page covers what your passkey does, which passkey
managers work and how to add a backup passkey.

## <span id="signing-and-secret-keys"></span>Signing key and secret key

Your wallet uses two keys, each with a different job:

- **Signing key.** Approves every payment. This key is your passkey itself. Its private part stays
  in the device or password manager that holds it. Your account can have two: the one you signed up
  with and an optional backup. No one else, including zk.money, can add or replace them.
- **Secret key.** Reads your balance and your payment history. Your passkey derives it with the
  [WebAuthn PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension), which gives a value
  unique to your passkey. When you add a backup passkey, zk.money locks a copy of this key on
  Ethereum that only the backup can access.

## <span id="which-passkeys-work"></span>Supported passkey managers

zk.money works with a passkey saved in:

- Apple Passwords
- Google Password Manager
- 1Password
- Proton Pass: on a computer through its browser extension, on a phone through its app. On an
  iPhone, use version 1.23 or later of the app.
- Windows Hello, on Windows 11: the passkey stays on this computer only, so add a
  [backup passkey](#backup-passkeys).
- Samsung Pass, on a Samsung Galaxy phone: sign up on the phone, in any browser. A computer may not
  reach a Samsung Pass passkey through the QR code, so expect to open your wallet with it on the
  phone.
- A security key. A Ledger's passkey does not appear under **Show passkeys**, so type your tag on
  the sign-in screen to reach it.
  - YubiKey 5 series
  - Trezor Model T, Safe 3, Safe 5 or Safe 7, on universal firmware. The Trezor Model One and
    Bitcoin-only firmware can't make a passkey.
  - Ledger Nano S, Nano S Plus, Nano X, Nano Gen5, Flex or Stax, with Ledger's Security Key app

zk.money doesn't support other passkey managers yet, such as Bitwarden, LastPass or Dashlane. To ask
for a password manager that is not on the list, email [bugs@obsidion.xyz](mailto:bugs@obsidion.xyz).

## <span id="backup-passkeys"></span>Backup passkeys

Your account can have a backup passkey as well as the one you signed up with. Either one opens your
wallet, on any device. If you lose one, sign in with the other.

Keep the backup somewhere other than your sign-up passkey. If your sign-up passkey is in Apple
Passwords, for example, save the backup in 1Password, in Google Password Manager or on a security
key. zk.money refuses a backup saved in the same place as your sign-up passkey.

**Settings > Passkeys** rates how safe your account is if you lose a passkey:

- **Poor** when your only passkey stays on one device, such as a security key.
- **Good** when your only passkey syncs through a password manager.
- **Excellent** when your account has a backup passkey.

<span id="backup-at-sign-up"></span>You can add a backup passkey for free during sign-up. If you add
one later, you pay a network fee.

<span id="backup-later"></span>To add one later, open **Passkeys** in **Settings** and choose
**Add a backup passkey**.

- You need your current passkey.
- Adding a backup later costs a network fee. You need enough in your balance to pay that fee.
- All pending transactions, such as withdrawals, deposits or adding to Savings, must finish before
  you can add a backup.
- Follow the instructions on the screen.

<span id="backup-new-address"></span>A backup passkey becomes part of your account, so adding one
later gives your account a new address. zk.money moves your balance and your Savings there for you.
Your tag stays the same.

- Open paylinks are cancelled and refunded.
- Request links you made before stop working. Make new ones.
- Sending, withdrawing, Savings and paylinks pause until the move finishes.
- Funds sent later to your old address, such as a deposit address you shared before, are still
  accessible. Open **Settings > Account history** and choose **Check for old funds** to move them.
  You need your first passkey to move these funds.

<span id="backup-sign-in"></span>To sign in with your backup, sign in as usual and pick your
backup passkey. It opens the same wallet, with the same balance and Activity.

## <span id="reaching-your-passkey"></span>Reaching your passkey

zk.money uses your browser's standard passkey prompt, so it works the same way as on any other site.
[passkeys.dev](https://passkeys.dev) explains how passkeys work across devices and security keys. If
the prompt goes wrong, see [Passkey troubleshooting](/docs/passkey-troubleshooting).

For the desktop app, see [Run the desktop app](/docs/desktop).
