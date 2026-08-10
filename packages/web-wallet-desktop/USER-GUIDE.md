# zk.money Desktop

zk.money Desktop runs the zk.money wallet **on your own computer**.

When you open the app, a Chrome window appears showing the wallet, and you sign in with **the same
passkey** that you normally use on zk.money. Your wallet, your accounts and your funds are exactly
the same — the only difference is that the website is served from your own computer instead of the
internet.

This means you can always reach your funds, even if the zk.money website is ever unavailable.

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
- **Your passkey must be available on this computer.**
  - **macOS**: passkeys stored in iCloud Keychain work automatically.
  - **Windows**: Windows Hello only holds passkeys created on that machine. For passkeys synced from
    elsewhere, sign in to Chrome (inside the app's window) to use Google Password Manager, or use
    your phone via the QR code option.
  - **Linux**: use Google Password Manager or your phone via the QR code option.
- **No staging password.** If the online wallet you use normally sits behind a password prompt, the
  desktop app skips it — that prompt is part of the website hosting, not the wallet itself.
- **Only install official releases.** The app contains a full copy of the wallet, so a tampered copy
  could steal your funds. Never download it from a third-party website.

---

## Troubleshooting

### Nothing opens, or the app says Chrome cannot be found

Install Google Chrome from https://www.google.com/chrome/ and open the app again. The app needs real
Chrome — Edge, Firefox, Safari and other browsers won't work, because they can't offer your zk.money
passkey the way Chrome does.

---

### Chrome opens but does not ask for my passkey

Make sure the passkey you use for zk.money is available on this computer:

- **Touch ID / iCloud Keychain** — you must be signed in to the same Apple account.
- **Windows Hello** — only works on the machine where the passkey was created.
- **Google Password Manager** — sign in to Chrome inside the app's window with the same Google
  account.
- **Hardware security key** — plug it in before signing in.
- **Phone** — choose the QR code option and scan it with the phone that holds the passkey.

---

### My passkey works, but my accounts don't appear

This usually means one of the following:

- you used a different passkey than the one originally used for your wallet — try again and pick the
  right one,
- this copy of the app targets a different network than the one your wallet lives on — check that
  you installed the release matching your wallet.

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

### The page shows an error or never finishes loading

Close the Chrome window completely, quit the app, and open it again. If it still fails, restart your
computer and try once more.
