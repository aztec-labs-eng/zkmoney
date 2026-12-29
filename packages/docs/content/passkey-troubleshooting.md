# Passkey troubleshooting

This page covers problems creating or using a passkey.

## <span id="sign-up-problems"></span>Problems at sign-up

If zk.money refuses your passkey, the message on screen says what went wrong and what to try. Most
problems have one of these fixes:

- **Use a supported passkey manager.** See
  [Supported passkey managers](/docs/passkeys#which-passkeys-work).
- **Ignore other password managers.** If one pops up, close it and use your browser's own prompt.
- **Use your phone.** Choose the phone option and scan the QR code.
- **Update your browser or device.** On a Mac, sign up in Safari 26 or later, or Firefox 139 or
  later. On an iPhone, update to iOS 18.4 or later.

A refused sign-up may still save a passkey. See
[Removing stale or unused passkeys](#leftover-passkey) before you try again.

<span id="save-somewhere-else"></span>On a Mac, Apple Passwords can hold a wallet's passkey only on
macOS 15 or later. Update macOS, or save the passkey with another provider.

## <span id="leftover-passkey"></span>Removing stale or unused passkeys

When sign-up or adding a backup passkey fails, your passkey provider may still save the passkey.
That passkey does not open any zk.money account, so you can delete it. Look for an entry named
**auth.zk.money** and delete only the unused passkey.

If you used a security key, such as a YubiKey, the passkey is saved on the key itself. Delete it
with the key maker's app, such as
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

<span id="not-offered"></span>If the browser does not offer your passkey, or says "Passkey not on
this device", these are the most common causes, with a fix for each:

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

## <span id="mac-wrong-key"></span>Your Mac's passkey does not open your wallet

Make sure your Mac runs macOS Tahoe 26.4.1 or later, or macOS Sequoia 15.7.5 or later. Earlier
versions have a passkey PRF bug, so a passkey made on your iPhone can't open your wallet on this
Mac.

## <span id="no-wallet-found"></span>"No wallet for this passkey"

The passkey you used doesn't open a wallet.

- **You picked a different passkey.** Choose **Show passkeys** and pick another, or type your tag so
  zk.money asks for the right one.
- **You signed up recently.** Until your tag is active, sign in on the browser you signed up on.
- **It's left over from a refused sign-up.** That passkey opens nothing. See
  [Removing stale or unused passkeys](#leftover-passkey).
- **You're on a Mac.** See [Your Mac's passkey does not open your wallet](#mac-wrong-key).

## <span id="auth-unreachable"></span>"Passkeys unavailable on this site"

The browser refused the passkey request. Update your browser, or on an iPhone, update to iOS 18.4 or
later. A password manager's browser extension can also block the request: turn off its passkey
option for zk.money, or use another browser.
