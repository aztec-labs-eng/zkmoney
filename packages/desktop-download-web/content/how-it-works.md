# How the local app works

zk.money Desktop lets you use your wallet with the same passkey you use on zk.money, even when the
zk.money website is unavailable.

The app does not recover or bypass your passkey. It runs a copy of the wallet website on your own
computer while making Chrome believe it is visiting `https://zk.money`, which is what lets Chrome
offer the same passkey it would offer on the real website.

The app changes nothing on your computer permanently. It starts a small local web server and a
dedicated Chrome profile, and both shut down when you close the wallet window. You do not set any of
this up yourself.

## What is actually happening

Your browser normally lets your zk.money passkey be used only by the real zk.money website. The app
temporarily makes Chrome treat your own computer as zk.money. Three things make that possible:

- the wallet website is bundled inside the app and runs locally,
- Chrome is told to connect to your own computer whenever it tries to reach `https://zk.money`,
- Chrome is given a private HTTPS certificate, so it still treats the connection as secure.

Nothing changes on the internet, in your DNS settings, or in your operating system. All of it
applies to the Chrome window the app opens, and your normal browser carries on as before.

## What the app does when you launch it

1. **Creates a private HTTPS certificate** that identifies itself as `zk.money`. It exists only on
   your computer, in the app's data folder, and no public certificate authority signs it because it
   never leaves your computer.
2. **Calculates that certificate's fingerprint** and tells Chrome to trust that one certificate,
   rather than turning certificate checking off.
3. **Starts a small web server** that serves the wallet bundled inside the app. It accepts
   connections from your own computer only, and uploads nothing.
4. **Attaches the certificate to that server**, so Chrome sees a secure HTTPS connection even though
   the site is running on your own machine.
5. **Points zk.money at your computer**, so Chrome connects locally instead of reaching the real
   servers. Only the window the app opened is affected.
6. **Opens a dedicated Chrome profile**, which keeps extensions, cached files, cookies and old
   service workers out of the way. Your wallet data lives inside this profile, separate from your
   normal browsing.
7. **Shuts the server down when you close the window.** Nothing keeps running in the background.

## What reaches the internet

Every page, script and image comes from the copy bundled inside the app, and no website assets are
fetched from the internet.

An internet connection is still needed for the wallet to do its actual job of reading your balances
and sending transactions on the network. It is also needed at startup: the app fetches its
configuration (which contracts to talk to) from zk.money each time it opens, and does not start
without it.

## Is your passkey copied

No. Your passkey never leaves your authenticator, whether that is Touch ID, Windows Hello, iCloud
Keychain or a security key. The wallet asks your authenticator to perform the same operation it
performs for zk.money, and your authenticator still enforces all of its normal checks.
