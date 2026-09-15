# How zk.money Desktop works

zk.money Desktop lets you use your wallet with **the same passkey** that you normally use on
zk.money, even if the zk.money website is unavailable.

The app **does not recover or bypass your passkey**. Instead, it runs a copy of the wallet website
on **your own computer** while making Chrome believe it is visiting `https://zk.money`. This allows
Chrome to use the same passkey that it would normally use on the real website.

The app **never modifies your computer permanently**. It only starts a small local web server and a
dedicated Chrome profile, and everything shuts down when you close the wallet window.

You don't have to set any of this up yourself — the app does everything automatically when you open
it. This document explains what happens under the hood.

---

## What is actually happening?

Normally your browser only allows your zk.money passkey to be used by the real zk.money website.

The desktop app temporarily makes Chrome think that your own computer **is** zk.money.

This is possible because:

- the wallet website is bundled inside the app and runs locally on your computer,
- Chrome is instructed to connect to your own computer whenever it tries to visit
  `https://zk.money`,
- Chrome is given a private HTTPS certificate so it still considers the connection secure.

No changes are made to the internet, your DNS settings, or your operating system.

Everything only applies to the Chrome window that the app opens. Your normal browser continues
working exactly as before.

---

## Why is this safe?

The wallet website never pretends to be some random website.

Instead, Chrome is explicitly told:

> "Whenever I visit zk.money, don't go to the internet. Use this copy that's stored on my own
> computer."

Your browser therefore behaves almost exactly as if the real zk.money website were running.

Because the local wallet website is being treated as zk.money, Chrome allows it to use the same
passkey.

---

## What the app does when you launch it

The app performs several small steps automatically.

### Step 1 — Create a private HTTPS certificate

The app creates a certificate that identifies itself as:

```
zk.money
```

This certificate only exists on your computer and is stored in the app's own data folder.

It is not signed by a public certificate authority because it never leaves your computer.

---

### Step 2 — Calculate the certificate fingerprint

The app calculates a fingerprint of the certificate.

Chrome is then instructed:

> "Only trust this one certificate."

This is much safer than disabling certificate checking completely.

---

### Step 3 — Start a small web server

The app starts a tiny web server that serves the wallet website bundled inside the app.

Nothing is uploaded anywhere. The server only accepts connections from your own computer.

---

### Step 4 — Enable HTTPS

The certificate is attached to the local web server.

Although the website is running entirely on your own computer, Chrome still sees a secure HTTPS
connection.

---

### Step 5 — Redirect zk.money to your own computer

Normally, visiting `https://zk.money` would contact the real zk.money servers.

Instead, Chrome is told:

> Whenever I try to reach zk.money, connect to my own computer instead.

Only the Chrome window opened by the app is affected.

Your normal browser continues working exactly as before.

---

### Step 6 — Open a dedicated Chrome profile

The app launches Chrome using its own dedicated profile.

This avoids interference from:

- browser extensions,
- cached files,
- cookies,
- old service workers.

Your wallet data lives inside this profile, completely separate from your normal browsing.

---

### Step 7 — Clean up when you're done

When you close the Chrome window, the app shuts down the local web server.

Nothing keeps running in the background.

---

## Why doesn't the browser complain about the certificate?

Normally browsers reject self-signed certificates.

Here, Chrome is instructed to trust **only the one certificate** that the app created.

It is **not** disabling HTTPS security for every website.

Only this one certificate, on this one computer, is accepted.

---

## Does this send anything to the internet?

Every page, script and image comes from the copy bundled inside the app — no website assets are
fetched from the internet.

An internet connection is needed for the wallet to do its actual job: reading your balances and
sending transactions on the network. At startup the app also fetches its configuration (which
contracts to talk to) from zk.money. If that service cannot be reached, the app starts on the copy
of the configuration built into this release and shows a notice saying so — the configuration may be
outdated until a reload finds the service again.

---

## Is my passkey copied?

No.

Your passkey never leaves your authenticator (for example Touch ID, Windows Hello, iCloud Keychain
or your security key).

The wallet website simply asks your authenticator to perform the same cryptographic operation that
it normally performs for zk.money.

Your authenticator still enforces all of its normal security checks.

---

## Security recommendations

To maximise your safety:

- Only use a copy of the app obtained from an official zk.money release.
- Verify its published checksum or signature if one is provided.
- Do not download the app from third-party websites.
- Close the wallet window when you have finished.

Because the app carries a full copy of the wallet website, a tampered copy could act as the real
wallet. Treat where you download it from with the same care as the wallet itself.
