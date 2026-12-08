# Passkeys

Your passkey is your zk.money account. This page has six parts:

- [Signing Key and Secret Key](#signing-and-secret-keys): what each key does.
- [Which Passkeys Providers are Supported](#which-passkeys-providers-are-supported).
- [Backup Passkeys](#backup-passkeys): a second passkey that also opens your wallet.
- [Reaching your Passkey](#reaching-your-passkey) on each device.
- [Problems at Sign-up](#sign-up-problems).
- [Problems at Sign-in](#sign-in-problems).

## <span id="signing-and-secret-keys"></span>Signing key and secret key

Your passkey unlocks the keys to your wallet. Each does a different job:

- **Signing key.** Approves every payment. This key is your passkey itself. Its private part stays
  in the device or password manager that holds it. Your account can have two: the one you signed up
  with and an optional backup. No one else, including zk.money, can add or replace them.
- **Secret key.** Reads your balance and your payment history. Your passkey derives it with the
  [WebAuthn PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension), which gives a value
  unique to your passkey. When you add a backup passkey, zk.money locks a copy of this key on
  Ethereum that only the backup can access.

## <span id="which-passkeys-providers-are-supported"></span>Which Passkeys Providers are Supported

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
- a security key (a Ledger's passkey is reached only by typing your tag on the sign-in screen: it
  does not appear under **Show passkeys**):
  - YubiKey 5 series
  - Trezor Model T, Safe 3, Safe 5 or Safe 7, on universal firmware. The Trezor Model One and
    Bitcoin-only firmware can't make a passkey.
  - Ledger Nano S, Nano S Plus, Nano X, Nano Gen5, Flex or Stax, with Ledger's Security Key app

zk.money doesn't support other passkey managers yet, such as Bitwarden, LastPass or Dashlane. If
you'd like to use a password manager you do not see on the list, tell us at [bugs@obsidion.xyz].

## <span id="backup-passkeys"></span>Backup passkeys

Your account can have a backup passkey as well as the one you signed up with. Either one opens your
wallet, on any device. If you lose one, sign in with the other.

Keep the backup somewhere other than your sign-up passkey. If your  
sign-up passkey is in Apple Passwords, for example, save the backup in 1Password, in Google
Password  
Manager or on a security key. zk.money refuses a backup saved in the same place as your sign-up  
passkey.

**Settings > Passkeys** rates how well your account survives losing a passkey:

- **Poor** when your only passkey stays on one device, such as a security key.
- **Good** when your only passkey syncs through a password manager.
- **Excellent** when your account has a backup passkey.

### <span id="backup-at-sign-up"></span>Add a backup passkey when you sign up

During account creation you can add a back-up passkey. This is free, if you decide to add it later,
this will incur network fees.

### <span id="backup-later"></span>Add one later

In **Settings**, open **Passkeys** and choose **Add a backup passkey**.

- You will need to have access to your current account passkey.
- Adding a backup later has a fee, this is dependent on network fees, you will need this minimum
  balance to add a backup.
- All ongoing transactions, such as withdrawals, deposits or adding to savings must have completed
  before you can add a backup.
- Follow the instructions on the screen.

### <span id="backup-new-address"></span>Your account moves to a new address

A backup passkey becomes part of your account, so adding one later gives your account a new address.
zk.money moves your balance and your Savings there for you. Your tag stays the same.

- Open paylinks are cancelled, and refunded.
- Request links you made before stop working. Make new ones.
- Sending, withdrawing, Savings and paylinks pause until the move finishes.
- Money sent later to your old address, such as to a deposit address you shared before, is still
  accessible. Open **Settings > Account history** and choose **Check for old funds** to move it.
  This needs your first passkey.

### <span id="backup-sign-in"></span>Signing in with your backup

Sign in as usual and pick your backup passkey. It opens the same wallet, with the same balance and
Activity.

## <span id="reaching-your-passkey"></span>Reaching your passkey

zk.money uses your browser's standard passkey prompt, so it works the same way as on any other site.
[passkeys.dev](https://passkeys.dev) explains how passkeys work across devices and security keys. If
the prompt goes wrong, see [Problems at sign-up](#sign-up-problems).

For zk.money Desktop, see [How to run the desktop app](/docs/desktop).

## <span id="sign-up-problems"></span>Problems at sign-up

If zk.money refuses your passkey, the message on screen says what went wrong and what to try. Most
problems have one of these fixes:

- **Use a supported passkey manager.** See [Which passkeys work](#which-passkeys-work).
- **Ignore other password managers.** If one pops up, close it and use your browser's own prompt.
- **Use your phone.** Choose the phone option and scan the QR code.
- **Update your browser or device.** On a Mac, sign-up needs Safari 26 or Firefox 139 or later. On
  an iPhone, it needs iOS 18.4 or later.

A refused sign-up may still save a passkey. See
[Removing stale or unused passkeys](#leftover-passkey) before you try again.

### <span id="save-somewhere-else"></span>Apple Passwords didn't work

On a Mac, Apple Passwords can hold a wallet's passkey only on macOS 15 or later. Update macOS, or  
save the passkey with another provider.

### <span id="leftover-passkey"></span>Removing Stale or Unused Passkeys

When a sign-up/ adding a back-up fails, your passkey provider may still save the passkey. This
passkey however does not access any zk.money accounts, so it can be deleted. Look for an entry named
**auth.zk.money** and delete the correct passkey.

If you used a security key, such as a YubiKey, the passkey is saved on the key itself. Delete it
with the key OEM app, such as
[Yubico Authenticator](https://docs.yubico.com/software/yubikey/tools/authenticator/auth-guide/fido2.html).
Don't reset the key to clear it: a reset deletes every passkey on the key, including the one that
opens your wallet.

To delete it, follow your passkey manager's help:

- **Apple Passwords:** [iPhone and iPad](https://support.apple.com/104955) or
  [Mac](https://support.apple.com/guide/passwords/mchl77e2cb66/mac)
- **Google Password Manager:**
  [Manage passkeys in Chrome](https://support.google.com/chrome/answer/13168025)
- **1Password:** [Save and sign in with passkeys](https://support.1password.com/save-use-passkeys/)
- **Bitwarden:** [Autofill passkeys](https://bitwarden.com/help/storing-passkeys/)
- **Windows Hello:** open **Settings > Accounts > Passkeys**, then **… > Delete passkey**
- **YubiKey:**
  [Yubico Authenticator: Passkeys](https://docs.yubico.com/software/yubikey/tools/authenticator/auth-guide/fido2.html)

## <span id="sign-in-problems"></span>Problems at sign-in

### <span id="not-offered"></span>The browser does not offer your passkey, or says "Passkey not on this device"

Passkeys work the same way on every site, so check the usual causes first:

- **Your passkey is on your phone.** Choose the QR code option, or **Use a different device**, and
  scan the code with your phone. Turn on Bluetooth on both devices. If you close the QR code window
  instead, zk.money says "Passkey not on this device".
- <span id="google-password-manager"></span>**Google Password Manager.** Sign Chrome in to the
  Google account that saved your passkey. A new passkey can take a few minutes to reach your
  computer.
- **Apple Passwords in Chrome on a Mac.** Allow Chrome in **System Settings > Privacy & Security >
  Passkeys Access for Web Browsers**.
- <span id="1password-extension"></span>**1Password on a computer.** Use the 1Password browser
  extension. On Windows, the 1Password app can't give zk.money your secret key.
- **An old browser.** Update it.

For anything else, see your passkey manager's own help:
[Apple](https://support.apple.com/guide/iphone/use-passkeys-to-sign-in-to-apps-and-websites-iphf538ea8d0/ios),
[Google](https://support.google.com/accounts/answer/13548313) or
[1Password](https://support.1password.com/save-use-passkeys/).

### <span id="mac-wrong-key"></span>Your Mac's passkey does not open your wallet

Make sure your Mac runs macOS Tahoe 26.4.1 or later, or macOS Sequoia 15.7.5 or later. Earlier
versions have a passkey PRF bug, so a passkey made on your iPhone can't open your wallet on this
Mac.

### <span id="no-wallet-found"></span>"No wallet for this passkey"

The passkey you used doesn't open a wallet.

- **You picked a different passkey.** Choose **Show passkeys** and pick another, or type your tag so
  zk.money asks for the right one.
- **You signed up recently.** Until your tag is active, sign in on the browser you signed up on.
- **It's left over from a refused sign-up.** That passkey opens nothing. See
  [Removing stale or unused passkeys](#leftover-passkey).
- **You're on a Mac.** See [Your Mac's passkey does not open your wallet](#mac-wrong-key).

### <span id="auth-unreachable"></span>"Passkeys unavailable on this site"

The browser refused the passkey request. Update your browser, or on an iPhone, update to iOS 18.4 or
later. A password manager's browser extension can also block the request: turn off its passkey
option for zk.money, or use another browser.
