# How to run the desktop app

zk.money Desktop runs the zk.money wallet on your own computer. A Chrome window opens showing the
wallet, and you sign in with the same passkey you use on zk.money. Your accounts and your funds are
the same. The only thing that changes is where the website is served from.

For how the desktop app makes your passkey work without the real website, see
[How the desktop app works](/docs/how-it-works).

## What you need

- The [zk.money desktop wallet installed](/docs/download).
- Google Chrome. The desktop app uses the Chrome you already have installed, and other browsers do not work.
- Your passkey, reachable from this computer. It does not have to be stored on it.

## How to use it

1. **Open zk.money Desktop.** A Chrome window appears showing the wallet.
2. **Sign in with your passkey.** Use the same one you use on zk.money.
3. **Close the window when you have finished.** Nothing keeps running in the background.

## Where your wallet data is stored

In the desktop app's own data folder on your computer, separate from your normal browser:
`~/Library/Application Support/zk.money Desktop` on macOS, `%APPDATA%\zk.money Desktop` on Windows,
and `~/.config/zk.money Desktop` on Linux. Your wallet data is in its `Chrome Profile` folder. Deleting the desktop app
or its data does not affect your money. Signing in with your passkey
brings back your accounts and balances. Contacts, activity and anything still pending, such as a tag
registration or a deposit, are stored only locally and hence it won't be recovered.

## What to watch for

- **Only install official releases.** The desktop app carries a full copy of the wallet, so a tampered copy
  could act as the real wallet and take your funds. Never download it from a third-party website,
  and check the file you got against its published fingerprint before you open it.
- **The desktop app does not update itself.** To update, download the latest release from the
  [download page](/docs/download), check its fingerprint, and install it over the old
  one. Your wallet data and settings are kept.
- **One tab runs the wallet at a time.** A second tab or window on the wallet says zk.money is open
  in another tab and offers **Use this tab**. Taking over interrupts whatever the other tab was
  doing, although transactions already submitted may still complete. Close the other tab instead when
  you can.
- **The first launch starts fresh.** The desktop app keeps its wallet data separate from your normal
  browser, so there is nothing there the first time you open it. Signing in with your passkey
  restores your accounts.
- **Anything involving your Ethereum wallet happens in your regular browser.** Some actions need a
  signature from an Ethereum wallet such as MetaMask, which lives in your normal browser rather than
  in this desktop app. When one comes up, the desktop app opens a page there showing what you are about to approve.
  Approve it and close the tab, and the desktop app picks the result up on its own.

## Reaching your passkey

Your passkey has to be reachable from this computer, but it does not have to be stored on it. The
desktop app's Chrome starts signed out of Google and without extensions. Pick the option that matches where
your passkey lives.

- **Apple Passwords.** On a Mac it is offered automatically. Allow Chrome to use Apple Passwords
  the first time it asks, then confirm with Touch ID. On any other computer, choose the QR code
  option and scan it with your iPhone. If Touch ID does not open your wallet, see
  [Your Mac's passkey does not open your wallet](/docs/passkeys#mac-wrong-key).
- **Google Password Manager.** On a Mac, sign the desktop app's Chrome in to the Google account that holds
  the passkey, as described under Troubleshooting below. See also
  [Your Google Password Manager passkey does not appear](/docs/passkeys#google-password-manager).
- **1Password.** Choose the QR code option and scan it with your phone, where the 1Password app
  holds your passkey. On a Mac, signing the desktop app's Chrome in to Google can bring your 1Password
  extension with it; unlock it, and it can offer your passkey. If zk.money says it got no secret
  key, see
  [1Password on a computer: use the browser extension](/docs/passkeys#1password-extension).
- **A hardware security key.** Plug it in.

The phone and security-key options work everywhere. On Linux, which has no built-in passkey storage,
use one of them or Google Password Manager. [Passkeys](/docs/passkeys) covers the rest.

## <span id="verify"></span>Verifying your download

Every release publishes a file called `SHA256SUMS`, a list of fingerprints with one per installer.
Checking the fingerprint proves the file on your disk is byte-for-byte the published one, and was
not corrupted or tampered with on the way.

Download `SHA256SUMS` from the
[official GitHub releases page](https://github.com/aztec-labs-eng/zkmoney/releases/latest/download/SHA256SUMS),
separate from the website the installer came from. Put it in the same folder as the installer,
usually Downloads, then run the command for your platform.

**macOS**, in Terminal:

```
cd ~/Downloads
shasum -a 256 --check --ignore-missing SHA256SUMS
```

You should see the file you downloaded followed by `OK`.

**Linux**, in a terminal:

```
cd ~/Downloads
sha256sum --check --ignore-missing SHA256SUMS
```

You should see the file you downloaded followed by `OK`.

**Windows**, in PowerShell:

```
cd ~\Downloads
Get-FileHash "zkmoney-desktop-windows-setup.exe"
```

Open `SHA256SUMS` in Notepad and compare the long code PowerShell printed with the one next to your
file's name. The whole string must be identical, and upper or lower case does not matter.

If the check says `FAILED`, or the codes differ, do not open the installer. Delete it and download
it again from the official download page.

## Pointing the wallet at a different service

The wallet talks to a few services on the internet: an Ethereum RPC, an Aztec node, and an
enclave. If one is unavailable, you can name a replacement, such as an Ethereum RPC from another
provider.

Change them in the wallet, as on the website: **Settings > Advanced > Endpoints**, or **Endpoints**
at the top of the page before you sign in. If the wallet cannot start, its error screen offers
**Change endpoints**. Save, and the wallet reloads on the new addresses. Leaving a field empty keeps
the built-in address.

The desktop app also has a settings page with the same fields, plus the contract configuration. Open it in
one of these ways:

- **Automatically.** If the wallet cannot start on zk.money's configuration, the desktop app opens the
  settings page instead of the wallet, with a message explaining what failed. This happens when
  zk.money's configuration service no longer serves a usable configuration, or when it cannot be
  reached and this release has no usable copy of its own. If the service is only down, the wallet
  starts on the copy this release shipped with and shows a notice. The page also opens when a saved
  setting is invalid.
- **From the error screen.** If the wallet says "zk.money could not load its configuration", click
  **Endpoint Settings** in its message.
- **macOS.** While the desktop app is running, right-click the zk.money Desktop icon in the Dock and choose
  **Endpoint Settings…**.
- **Windows and Linux.** While the desktop app is running, click the zk.money icon in the system tray, next
  to the clock. On Windows it may be hidden behind the **^** arrow. If a menu opens instead of the
  settings page, choose **Endpoint Settings…**.

The menu item is unavailable for a moment while the desktop app starts or relaunches. On the settings page,
click **Save & relaunch wallet**.

If zk.money stops serving its configuration for good, the settings page can start the wallet on the
copy this release shipped with. Check for a newer release first: an out-of-date desktop app sees the same
thing once zk.money moves to new contracts. If there is none, turn on **Use the shipped copy,
whatever the live service says** under **Shipped configuration**, and save. On the shipped copy,
transactions may fail if zk.money has moved since, so confirm through a source you trust before you
send money.

Leave **Configuration URL** empty unless someone you trust publishes a replacement after zk.money's
own is gone for good. The configuration at that URL decides which contracts the wallet sends money
to, so a URL from an attacker points the wallet at the attacker's contracts. Never use one a
stranger sent you.

If you set addresses in an earlier version of the desktop app, enter them again: they are not carried over.

Only use addresses from a source you trust. Never paste one a stranger sent you. Whoever runs an
Aztec node you use sees your IP address and can tell which transactions your wallet sends and
receives, but not what is in them.

## <span id="old-network"></span>Funds on the old network

Refunds and withdrawals from the previous zk.money version, on Aztec v5, read the old network
through the **Old network node URL** endpoint. If zk.money's old network node stops answering, you
can serve the old network from your own computer instead.

A copy of the frozen v5 chain is stored permanently and immutably on Arweave, with the software that
serves it and a guide. Its file list is at
<https://arweave.ar.io/MVo3KqBjIuJgZYSmvkZU2_atf1PRKoxQ6DOb4R0DnLI/>. If that address does not load,
replace `arweave.ar.io` with another Arweave gateway, such as `ardrive.net`. Start with the guide,
`README.md`.

Download every file on the list into one folder, check them with `SHA256SUMS`, and run
`recover.sh`. When it prints a local address, paste that address into **Old network node URL** and
save. Keep `recover.sh` running until your refund or withdrawal is done.

## Troubleshooting the desktop app

If the desktop app does not work, one of these is usually the cause:

- **Nothing opens, or the desktop app cannot find Chrome.** Install Google Chrome and open the desktop app again.
  Edge, Firefox and Safari do not work, because they cannot offer your zk.money passkey the way
  Chrome does.
- **Chrome opens but does not ask for your passkey.** See
  [The browser does not offer your passkey](/docs/passkeys#not-offered).
- **A passkey saved in Google Password Manager does not appear.** The desktop app's Chrome starts signed
  out of Google, so it cannot see it. On a Mac, sign the desktop app's Chrome in: click the wallet window,
  choose **Chrome > Settings** in the menu bar, then **You and Google**, and sign in to the account
  that holds the passkey. See
  [Your Google Password Manager passkey does not appear](/docs/passkeys#google-password-manager)
  for what Chrome may ask next.
- **Your passkey works, but your accounts do not appear.** This copy of the desktop app may target a
  different network than your wallet does. Check that the release you installed matches your wallet
  and is up to date. Otherwise, see ["No wallet for this passkey"](/docs/passkeys#no-wallet-found)
  and, on a Mac, [Your Mac's passkey does not open your wallet](/docs/passkeys#mac-wrong-key).
- **The page shows an error or never finishes loading.** Close the Chrome window, quit the desktop app, and
  open it again. If it still fails, restart your computer and try once more.
