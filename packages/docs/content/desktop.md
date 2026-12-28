# Run the desktop app

This page covers how to download, verify and install the desktop app, and how to fix common problems. You need Google Chrome and access to your zk.money passkey. The passkey can be on your computer, your phone or a security key.

<span id="installers"></span>

## Download the installer

Choose the file for your computer. Only install the app from an [official zk.money release on GitHub](https://github.com/aztec-labs-eng/zkmoney/releases). These links download the latest version.

| Computer | Installer |
| --- | --- |
| Mac with Apple silicon | [macOS (Apple silicon)](https://github.com/aztec-labs-eng/zkmoney/releases/latest/download/zkmoney-desktop-mac-arm64.dmg) |
| Mac with an Intel processor | [macOS (Intel)](https://github.com/aztec-labs-eng/zkmoney/releases/latest/download/zkmoney-desktop-mac-x64.dmg) |
| Windows (x64) | [Windows installer](https://github.com/aztec-labs-eng/zkmoney/releases/latest/download/zkmoney-desktop-windows-setup.exe) |
| Linux (x86-64) | [Linux AppImage](https://github.com/aztec-labs-eng/zkmoney/releases/latest/download/zkmoney-desktop-linux-x86_64.AppImage) |

<span id="verify"></span>

## Verify the download

Before you open the installer, download [SHA256SUMS](https://github.com/aztec-labs-eng/zkmoney/releases/latest/download/SHA256SUMS) from the same release. Save both files in **Downloads**. The list gives a fingerprint for each file so you can check that yours matches the release.

On macOS (Terminal):

```sh
cd ~/Downloads
shasum -a 256 zkmoney-desktop-mac-*.dmg
```

On Windows (PowerShell):

```powershell
cd ~\Downloads
Get-FileHash .\zkmoney-desktop-windows-setup.exe -Algorithm SHA256
```

On Linux (terminal):

```sh
cd ~/Downloads
sha256sum zkmoney-desktop-linux-x86_64.AppImage
```

Open `SHA256SUMS` and compare the entire fingerprint. If they do not match, delete the installer and download both files again from the same official release.

## Install and sign in

1. Install the app. On macOS, open the `.dmg` and drag the app to **Applications**. On Windows, run the `.exe`. On Linux, allow the AppImage to run as a program in its file permissions.
2. Open the app. It starts Chrome in a separate profile. If Chrome is not installed, install [Google Chrome](https://www.google.com/chrome/) and try again.
3. Sign in with the same passkey you use on the website. If Chrome does not offer it, see [Find your passkey](#find-your-passkey).

If an action needs approval from an Ethereum wallet such as MetaMask, the app opens a page in your usual browser. Check the details there. After you approve, close that tab and return to the app.

To quit, close the wallet window. To update, [download the latest installer](#installers), verify it and install it over the old version. The app does not update itself.

<span id="find-your-passkey"></span>

## Find your passkey

The app's Chrome profile starts without extensions and signed out of Google.

- Phone: choose the QR code option and scan it with the phone that holds your passkey.
- Security key: plug it in and follow Chrome's prompt.
- Apple Passwords on Mac: allow Chrome to use Apple Passwords when prompted, then confirm with Touch ID. If it opens the wrong wallet, see [Mac passkeys](/docs/passkey-troubleshooting#mac-wrong-key).
- Google Password Manager: sign in to Chrome in the app's profile with the Google account that holds the passkey. On Mac, choose **Chrome > Settings > You and Google**.
- 1Password: use the QR code with your phone or the [1Password extension](/docs/passkey-troubleshooting#1password-extension) in the app's Chrome profile.

If Chrome still does not offer your passkey, see [Problems at sign-in](/docs/passkey-troubleshooting#sign-in-problems). If Chrome accepts it but your account does not appear, check that you have the latest release for the right network. See [No wallet for this passkey](/docs/passkey-troubleshooting#no-wallet-found).

## Where your wallet data lives

Your wallet data lives in the `Chrome Profile` folder inside the app's data folder:

- macOS: `~/Library/Application Support/zk.money Desktop`
- Windows: `%APPDATA%\zk.money Desktop`
- Linux: `~/.config/zk.money Desktop`

Signing in restores your account and balance. It does not copy contacts or pending work from your usual browser. Before you delete the folder, finish any pending deposits or registration.

## Change a network service

If your Ethereum provider, Aztec node or Oxide enclave stops responding, open **Settings > Advanced > Endpoints** and replace it with an alternative URL. If the wallet cannot start, select **Change endpoints** on the error screen instead. Network providers can see [what your wallet looks up](/docs/privacy).

<span id="configuration"></span>

## If the configuration will not load

The configuration tells the wallet which contracts to use. If zk.money's configuration service is unreachable, the app tries the copy that came with your installer. If it cannot use that copy, or the service rejects the request, the app opens **Endpoint Settings**.

Check for a newer release first. If the service has shut down and there is no newer release, go to **Shipped configuration**, turn on **Use the shipped copy, whatever the live service says** and select **Save and relaunch**. Check that the contracts are still current before sending money.

Leave **Configuration URL** empty unless you trust the publisher of a replacement. A malicious configuration can send your funds to the wrong contracts. See [Services and risks](/docs/trust#parties).

<span id="old-network"></span>

## Access money on the old network

Refunds and withdrawals from zk.money v5 use **Old network node URL**. If that node stops responding, you can run a copy of the old network on your computer.

1. Open the [v5 archive on Arweave](https://arweave.ar.io/MVo3KqBjIuJgZYSmvkZU2_atf1PRKoxQ6DOb4R0DnLI/) and read `README.md`. If the page will not load, replace `arweave.ar.io` in the URL with `ardrive.net`.
2. Download all the files into one folder and check them against the archive's `SHA256SUMS` before running `recover.sh`.
3. Paste the local address it prints into **Old network node URL** and save. Keep `recover.sh` running until your [refund or withdrawal](/docs/upgrades) finishes.
