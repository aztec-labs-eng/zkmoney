# Passkeys

Your passkey is your zk.money account. This page has six parts:

- [Signing key and secret key](#signing-and-secret-keys): what each key does.
- [Which passkeys work](#which-passkeys-work).
- [Backup passkeys](#backup-passkeys): a second passkey that also opens your wallet.
- [Reaching your passkey](#reaching-your-passkey) on each device.
- [Problems at sign-up](#sign-up-problems).
- [Problems at sign-in](#sign-in-problems).

## <span id="signing-and-secret-keys"></span>Signing key and secret key

Your passkey unlocks the keys to your wallet. Each does a different job:

- **Signing key.** Approves every payment. This key is your passkey itself. Its private part stays
  in the device or password manager that holds it. Your account can have two: the one you signed up
  with and an optional backup. No one else, including [zk.money](http://zk.money), can add or
  replace them.
- **Secret key.** Reads your balance and your payment history. Your passkey derives it with the
  [WebAuthn PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension), which gives a value
  unique to your passkey. When you add a backup passkey, [zk.money](http://zk.money) locks a copy of
  this key on Ethereum that only the backup can access.

## <span id="which-passkeys-work"></span>Which passkeys work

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

[zk.money](http://zk.money) doesn't support other passkey managers yet, such as Bitwarden, LastPass
or Dashlane. If you'd like to use a password manager you do not see on the list, tell us at
[ADDRESS].

// TODO: BEFORE PUBLISH GET THIS ADDRESS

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

If zk.money refuses your passkey, the message on screen says what went wrong and
what to try. Most problems have one of these fixes:

- **Use a supported passkey manager.** See [Which passkeys work](#which-passkeys-work).
- **Ignore other password managers.** If one pops up, close it and use your browser's own prompt.
- **Use your phone.** Choose the phone option and scan the QR code.
- **Update your browser or device.** On a Mac, sign-up needs Safari 26 or Firefox 139 or later. On
  an iPhone, it needs iOS 18.4 or later.

A refused sign-up may still save a passkey. See [A passkey is left over](#leftover-passkey) before you try again.

### <span id="save-somewhere-else"></span>Apple Passwords didn't work

On a Mac, Apple Passwords can hold a wallet's passkey only on macOS 15 or later. Update macOS, or
save the passkey in another manager or on your phone.

### <span id="leftover-passkey"></span>A passkey is left over

A website cannot reliably delete a passkey, so a refused sign-up usually leaves one behind. The
passkey from the refused attempt opens nothing and is safe to delete. It is saved wherever the
prompt that answered saved it: the phone you scanned with, the security key you used, or this
computer when the message said a manager on this computer saved it. If you are not sure one was
saved, check there.

Look for **auth.zk.money** in the list; some managers show it as zk.money. The leftover is the entry
made at the time of the refused sign-up. If you signed up successfully after it, the entry from that
later sign-up is your wallet's passkey: keep it, and keep any zk.money passkey you sign in with.
Delete an entry only when you are sure it came from the refused attempt; if you cannot tell them
apart, leave both. A spare entry only clutters the list, while deleting the wrong one loses the
wallet. Deleting the leftover before you sign up again keeps the browser's list to the passkey that
works.

- **Apple Passwords.** On an iPhone or iPad, open the Passwords app, tap Passkeys, tap the entry,
  tap Edit, then Delete Passkey. On iOS 17, it is under **Settings > Passwords**. On a Mac, open the
  Passwords app, click All, select the entry, click Edit, then Delete Passkey. On macOS 14, it is
  under **System Settings > Passwords**.
- **Google Password Manager.** On an Android phone, open Chrome, tap **⋮ > Settings > Google
  Password Manager > Passkeys**, tap the entry, then Delete. On an iPhone or iPad, the list is in
  Chrome under **⋯ > Password Manager**. On a computer, open Chrome, choose **⋮ > Passwords and
  autofill > Google Password Manager**, open the entry and choose Delete.
- **1Password.** In the 1Password app or browser extension, open the item, choose Edit, remove the
  passkey field, then Save. If the item holds nothing else, delete the item.
- **Bitwarden.** In the web app, browser extension or desktop app, open the item, choose Edit,
  select the delete icon beside the Passkey field, confirm, then Save.
- **Windows Hello.** On Windows 11, open **Settings > Accounts > Passkeys**, then **… > Delete
  passkey** beside the entry.
- **A security key.** For a YubiKey, open Yubico Authenticator on a computer or an Android phone
  (the iPhone version has no passkey list), choose Passkeys, unlock with the key's PIN, open the
  entry and choose Delete passkey. For another maker's key, use that maker's app to delete the one
  passkey; a key's "reset" wipes every passkey on it.
- **Another passkey manager.** Open its list of passkeys or logins, search for auth.zk.money, and
  delete that entry.

## <span id="sign-in-problems"></span>Problems at sign-in

### <span id="not-offered"></span>The browser does not offer your passkey, or says "Passkey not on this device"

A browser can only offer a passkey it can reach. If yours is on your phone, choose the QR code
option and scan it with the phone. Turn on Bluetooth on both devices and keep both online. If no QR
code appears, look for "More options" or "Use a different device". Closing the QR window instead
makes zk.money say "Passkey not on this device".

On a Mac, Chrome can use Apple Passwords only if you allow it in **System Settings > Privacy &
Security > Passkeys Access for Web Browsers**.

If no option appears at all, update your browser.

### <span id="google-password-manager"></span>Your Google Password Manager passkey does not appear

A passkey in Google Password Manager belongs to the Google account it was saved under, often the one
on your phone. Chrome on a computer offers it only when that Chrome is signed in to the same Google
account. If you use a sync passphrase, Chrome needs it first, and it may ask for your Google
Password Manager PIN or your Android screen lock the first time. A passkey you just made can take a
few minutes to reach the computer. Scanning the QR code with your phone may also need a Chrome
signed in to that account.

Apple Passwords passkeys do not depend on Google.

### <span id="1password-extension"></span>1Password on a computer: use the browser extension

On a computer, 1Password gives zk.money your secret key through its browser extension. On a Mac the
1Password app can answer too, as the Mac's passkey provider (System Settings > General > AutoFill &
Passwords), and it gives the key there as well. On Windows the 1Password app can also answer, in the
Windows passkey window, and there it gives none: zk.money shows "Try a different passkey manager".
Sign in or sign up again and use the extension's pop-up instead. If you don't have the extension,
install it or turn it on and reload the page, or choose the QR code option and use the 1Password app
on your phone.

### <span id="mac-wrong-key"></span>Your Mac's passkey does not open your wallet

On macOS 15 before 15.7.5, and on macOS 26.0 to 26.3, a Mac's copy of a passkey made on an iPhone
can give the wrong secret key. This is an Apple bug. Macs updated to 15.7.5 or a later macOS 15, or
to 26.4.1 or later, read it right in our tests; 26.4.0 was not tested, and the macOS 15 result rests
on a small number of Macs. A passkey made on the Mac itself has read right in every test. zk.money
refuses the wrong secret key, so nothing is lost, and may say "This computer is returning the wrong
key". Choose **Use my phone** and scan the QR code with your iPhone. After that you stay signed in
until you sign out or this browser clears its data (Safari clears a site's data after about a week
without a visit). Updating macOS is worth a try: later versions fixed this on the Macs we tested. To
use a security key or another passkey, choose **Show passkeys**, or **Use a different passkey** on
the unlock screen.

### <span id="no-wallet-found"></span>"No wallet for this passkey"

The passkey you used did not open a wallet zk.money can find.

- You may have picked a different passkey. Choose **Show passkeys** and pick another, or type your
  tag on the sign-in screen so zk.money asks for the passkey that tag uses.
- On a Mac, this computer's copy of your passkey may be giving the wrong secret key (see
  [Your Mac's passkey does not open your wallet](#mac-wrong-key)). Choose **Use my phone**, and
  updating macOS is worth a try.
- Until your tag is active, a different browser may not find your wallet. Sign in on the browser you
  signed up on.
- A passkey left by a refused sign-up opens nothing. Choose **Show passkeys** and pick another, and
  see [A passkey is left over](/docs/passkeys#leftover-passkey) to delete it.

### <span id="auth-unreachable"></span>"Passkeys unavailable on this site"

Your passkey belongs to `auth.zk.money`, which lists the zk.money sites allowed to use it. This
message means the browser refused the passkey request on this site, on the website or in zk.money
Desktop.

- If the message says zk.money needs iOS 18.4 or later, update iOS in Settings, or use another
  device.
- Otherwise, a password manager's browser extension may have blocked the request. Turn off the
  extension's passkey option for this site, or use another browser. If the message names Bitwarden,
  add the address it gives to Bitwarden's excluded domains. An out-of-date browser can also refuse,
  so update it.
