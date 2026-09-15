# zk.money Desktop

zk.money Desktop runs the zk.money wallet **on your own computer**.

When you open the app, a Chrome window appears showing the wallet, and you sign in with **the same
passkey** that you normally use on zk.money. Your wallet, your accounts and your funds are exactly
the same — the only difference is that the website is served from your own computer instead of the
internet.

This means you can still open your wallet even if the zk.money website is unavailable — it still
needs the network services listed under Troubleshooting to do its work.

Curious how the app makes your passkey work without the real website? See
[HOW-IT-WORKS.md](./HOW-IT-WORKS.md) for more details.

---

## Using the app

1. Make sure **Google Chrome** is installed. The app uses your installed Chrome — other browsers
   won't work.
2. Open **zk.money Desktop**.
3. A Chrome window appears showing the wallet.
4. When prompted, use the same passkey that you normally use for zk.money.
5. When you have finished, simply close the window. Nothing keeps running in the background.

---

## Where is my wallet data stored?

In the app's own data folder on your computer, separate from your normal browser. Deleting the app
or its data does not affect your funds — they live on the network, and signing in with your passkey
restores everything.

---

## Things to know

- **One window at a time.** The wallet locks its local database while it runs. Don't open extra tabs
  on the wallet, and don't try to open the app twice.
- **The first launch starts fresh.** The app keeps its wallet data separate from your normal
  browser, so the first time you open it there is nothing there yet. Signing in with your passkey
  restores your accounts.
- **Your passkey has to be reachable from this computer** — it doesn't have to be stored on it. Pick
  the option that matches where your passkey lives:

  - **iCloud Keychain** — on a Mac it's offered automatically: allow Chrome to use iCloud Keychain
    the first time it asks, then confirm with Touch ID. On any other computer, choose the QR code
    option and scan it with your iPhone.
  - **Google Password Manager** (a passkey you created in Chrome) — choose the **QR code option**
    and scan it with a phone signed in to the same Google account; Google Password Manager syncs the
    passkey to it.
  - **Windows Hello** — offered automatically, but only on the machine where the passkey was
    created.
  - **Hardware security key** — plug it in; works on every platform.

  The phone and security-key options work everywhere — on Linux, which has no built-in passkey
  storage, they are the only options.

- **Anything involving your Ethereum wallet happens in your regular browser.** Some actions need a
  signature from your Ethereum wallet (e.g. MetaMask), which lives in your normal browser rather
  than in this app. When one comes up, the app opens a page there showing what you're about to
  approve, and your wallet asks you to confirm it. Approve it and close the tab; the app picks the
  result up on its own.
- **Only install official releases.** The app contains a full copy of the wallet, so a tampered copy
  could steal your funds. Never download it from a third-party website — and see "Verifying your
  download" below to check the file you got.

---

## Verifying your download (optional, recommended)

Every release publishes a small file called `SHA256SUMS` — a list of fingerprints, one per
installer. Checking the fingerprint proves the file on your disk is byte-for-byte the one we
published, and wasn't corrupted or tampered with on the way.

Download `SHA256SUMS` from the
[official GitHub releases page](https://github.com/aztec-labs-eng/obsidion-wallet/releases/latest/download/SHA256SUMS),
separate from the websites the installers come from. Put it into the same folder as the installer
(usually Downloads), then:

**macOS** — open Terminal and run:

```
cd ~/Downloads
shasum -a 256 --check --ignore-missing SHA256SUMS
```

You should see the file you downloaded followed by `OK`.

**Windows** — open PowerShell and run:

```
cd ~\Downloads
Get-FileHash "zkmoney-desktop-windows-setup.exe"
```

Open `SHA256SUMS` in Notepad and compare the long code PowerShell printed with the one next to your
file's name — the whole string must be identical (upper/lower case doesn't matter).

**Linux** — open a terminal and run:

```
cd ~/Downloads
sha256sum --check --ignore-missing SHA256SUMS
```

You should see the file you downloaded followed by `OK`.

**If the check says `FAILED` or the codes differ, don't open the installer — delete it and download
it again from the official download page.**

---

## Troubleshooting

### Nothing opens, or the app says Chrome cannot be found

Install Google Chrome from https://www.google.com/chrome/ and open the app again. The app needs real
Chrome — Edge, Firefox, Safari and other browsers won't work, because they can't offer your zk.money
passkey the way Chrome does.

---

### Chrome opens but does not ask for my passkey

The prompt can only offer passkeys it can reach. Go through the option that matches where yours
lives:

- **On your phone** (works for Google Password Manager and iCloud passkeys alike) — choose the QR
  code option and scan it with the phone. Check that: the phone is signed in to the **same account**
  that holds the passkey (Google account for Google Password Manager, Apple account for iCloud),
  **Bluetooth is on** on both devices, and **both are online**. If you don't see a QR code in the
  prompt, look for "More options" or "Use a different device".
- **Touch ID / iCloud Keychain** (Mac) — check you're signed in to the same Apple account, and that
  Chrome is allowed to use iCloud Keychain: it asks the first time; if that was ever declined, turn
  it on in macOS **System Settings → Privacy & Security → Passkeys Access for Web Browsers**.
- **Windows Hello** — only offers passkeys created on this machine. For a passkey created anywhere
  else, use the phone option.
- **Hardware security key** — plug it in before clicking sign-in, then touch it when it blinks.

If none of the options appear at all, update Chrome — the passkey features the wallet relies on need
a recent version.

Note: a passkey saved in Google Password Manager in this computer's **normal** Chrome can't be used
directly — the app runs its own separate Chrome profile, and its bare window has no way to sign in
to Chrome. The phone route above reaches the same passkey, because Google Password Manager syncs it
to your phone.

---

### My passkey works, but my accounts don't appear

This usually means one of the following:

- you used a different passkey than the one originally used for your wallet — try again and pick the
  right one,
- this copy of the app is targeting a different network or configuration than the one your wallet
  uses — check that you have installed the release that matches your wallet and that it is up to
  date.

---

### A service the wallet depends on is unavailable

The wallet talks to a few services on the internet (an Ethereum connection, an Aztec network node,
and a signing service). If one of them is down, the app has a **settings page** where you can point
the wallet at a replacement — for example an Ethereum endpoint from another provider, or an
alternative address announced on zk.money's official channels.

How to open the settings page:

- **Automatically** — if the app detects at startup that the Ethereum connection is down, it opens
  the settings page instead of the wallet, with a message explaining what failed.
- **macOS** — while the app is running, right-click the **zk.money Desktop icon in the Dock** and
  choose **Endpoint Settings…**.
- **Windows / Linux** — while the app is running, click the **zk.money icon in the system tray**
  (the icon area next to the clock; on Windows it may be hidden behind the **^** arrow).

On the page, fill in the replacement address and click **Save & relaunch wallet** — the wallet
restarts with the new address. Each field shows the app's built-in address as a placeholder; leaving
a field empty means "use the built-in one".

Only use addresses you got from a source you trust. Never paste anything a stranger sent you.

---

### A banner says the configuration service could not be reached

The wallet also fetches a small configuration file from zk.money when it opens. If that service
cannot be reached, the wallet still opens, on the configuration built into this release, and shows a
banner saying so. That configuration may be outdated, so anything that talks to the network may fail
until the service is back — press **Reload** on the banner to try again before sending anything. No settings change is needed, and the settings page cannot point this service elsewhere.

---

### The page shows an error or never finishes loading

Close the Chrome window completely, quit the app, and open it again. If it still fails, restart your
computer and try once more.
