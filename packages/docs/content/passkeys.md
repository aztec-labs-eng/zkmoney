# Passkeys

A [passkey](/docs/glossary#passkey) is a user's zk.money account. This page explains the keys a passkey controls, supported managers, backup passkeys and sign-in troubleshooting.

## <span id="signing-and-secret-keys"></span>Signing key and secret key

Each passkey controls two keys:

- [Signing key](/docs/glossary#signing-key): approves every payment and stays inside the device or passkey manager. An account can hold up to two signing keys (the sign-up passkey and one backup). No service, including zk.money, can add or replace them.
- [Secret key](/docs/glossary#secret-key): reads the private balance and payment history. The passkey derives it with the [WebAuthn PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension). When a user adds a backup passkey, zk.money stores an encrypted copy on Ethereum that only the backup passkey can open.

## <span id="which-passkeys-work"></span>Supported passkey managers

zk.money supports passkeys saved in:

- Apple Passwords
- Google Password Manager
- 1Password (through the browser extension on a computer)
- Proton Pass (browser extension on a computer; app version 1.23 or later on iPhone)
- Windows Hello on Windows 11 (stays on one computer, so add a [backup passkey](#backup-passkeys))
- Samsung Pass on a Samsung Galaxy phone (sign up on the phone; computers may not reach it over QR)
- Security keys: YubiKey 5 series; Trezor Model T, Safe 3, Safe 5 or Safe 7 on universal firmware; Ledger Nano S, Nano S Plus, Nano X, Nano Gen5, Flex or Stax with Ledger's Security Key app (enter the tag on sign-in, as Ledger passkeys do not appear under **Show passkeys**)

zk.money does not support Bitwarden, LastPass or Dashlane yet. Users can request another manager at [bugs@obsidion.xyz](mailto:bugs@obsidion.xyz).

## <span id="backup-passkeys"></span>Backup passkeys

An account can have a second passkey that opens the same wallet on any device. Save the backup in a different manager from the sign-up passkey. zk.money rejects a backup stored in the same place.

**Settings** > **Passkeys** rates account protection as Poor (one passkey on one device), Good (one synced passkey) or Excellent (a backup passkey is active).

<span id="backup-at-sign-up"></span>Adding a backup passkey during sign-up is free. Adding one later costs a network fee.

<span id="backup-later"></span>To add a backup passkey later, finish any pending deposits, withdrawals or Savings moves first, keep the current passkey available and keep enough balance to cover the network fee:

1. Open **Settings** and select **Passkeys**.
2. Select **Add backup passkey**.
3. Follow the prompts to save the backup and approve the move with the current passkey.

<span id="backup-new-address"></span>Adding a backup passkey later moves the account to a new address on [the Aztec Network](/docs/glossary#aztec-network) while keeping the same tag. zk.money moves the Wallet and Savings balances automatically. Open paylinks are cancelled and refunded, earlier request links stop working and payments pause until the move finishes. To sweep funds sent later to the earlier address, open **Settings** > **Account activity**, select **Check for money** and approve with the sign-up passkey.

<span id="backup-sign-in"></span>To sign in with a backup passkey, sign in as usual and choose the backup passkey.

## <span id="reaching-your-passkey"></span>Reaching a passkey

zk.money uses the browser's standard passkey prompt. See [passkeys.dev](https://passkeys.dev) for cross-device and security-key guides, or [How to run the desktop app](/docs/desktop) for the desktop app.

## <span id="sign-up-problems"></span>Problems at sign-up

When zk.money refuses a passkey, the on-screen message explains why. Common fixes:

- Use one of the [Supported passkey managers](#which-passkeys-work).
- Dismiss unsupported password manager pop-ups and use the browser's own prompt.
- Choose the phone option and scan the QR code.
- Update the browser or OS: Mac requires Safari 26 or Firefox 139 or later; iPhone requires iOS 18.4 or later.
- <span id="save-somewhere-else"></span>On a Mac, Apple Passwords requires macOS 15 or later. Update macOS or use another supported manager.

<span id="leftover-passkey"></span>A failed sign-up or backup add may still leave an unused passkey named `auth.zk.money` in the passkey manager. Delete that unused entry before retrying. Never reset a hardware security key to clear one entry, as resetting erases every passkey on the key. Help guides: [Apple iPhone and iPad](https://support.apple.com/104955), [Apple Mac](https://support.apple.com/guide/passwords/mchl77e2cb66/mac), [Google Chrome](https://support.google.com/chrome/answer/13168025), [1Password](https://support.1password.com/save-use-passkeys/), [Bitwarden](https://bitwarden.com/help/storing-passkeys/), Windows Hello (**Settings** > **Accounts** > **Passkeys** > **…** > **Delete passkey**) and [Yubico Authenticator](https://docs.yubico.com/software/yubikey/tools/authenticator/auth-guide/fido2.html).

## <span id="sign-in-problems"></span>Problems at sign-in

- <span id="not-offered"></span>Passkey not offered or "Passkey not on this device": choose the QR code option or **Use a different device** with Bluetooth enabled on both devices. Closing the QR window triggers this error.
- <span id="google-password-manager"></span>Google Password Manager: sign Chrome in to the Google account that holds the passkey and wait a few minutes for a new passkey to sync.
- Apple Passwords in Chrome on a Mac: allow Chrome in **System Settings** > **Privacy & Security** > **Passkeys Access for Web Browsers**.
- <span id="1password-extension"></span>1Password on a computer: use the 1Password browser extension. The Windows desktop app cannot supply the secret key.
- <span id="mac-wrong-key"></span>Mac passkey fails to open the wallet: update to macOS Tahoe 26.4.1 or later, or macOS Sequoia 15.7.5 or later, to avoid a macOS passkey PRF bug.
- <span id="no-wallet-found"></span>"No wallet for this passkey": select **Show passkeys** and choose another passkey, or enter the tag directly. Before a new tag settles, sign in on the browser that started sign-up. Delete leftover entries from failed sign-ups.
- <span id="auth-unreachable"></span>"Passkeys unavailable on this site": update the browser (or iOS 18.4 or later on iPhone) and turn off passkey interception in unsupported password manager extensions.
- Manager guides: [Apple](https://support.apple.com/guide/iphone/use-passkeys-to-sign-in-to-apps-and-websites-iphf538ea8d0/ios), [Google](https://support.google.com/accounts/answer/13548313) and [1Password](https://support.1password.com/save-use-passkeys/).
