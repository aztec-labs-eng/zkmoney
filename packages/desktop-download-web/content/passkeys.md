# Passkeys

Your passkey is your zk.money account. This page explains the two keys it gives you, which passkeys
work, how to reach yours from each device, and what to do when something goes wrong.

## <span id="two-keys"></span>Your two keys

Your passkey gives zk.money two keys: one for your funds and one for your privacy.

- **Signing key.** Approves every payment. It is the passkey's own key, and it never leaves your
  passkey. Your account accepts only this key, and it is built into your account's address.
- **Secret key.** Reads your balance and your payment history. Your passkey makes it with the
  [WebAuthn PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension), which gives a secret
  value that only this passkey can produce. zk.money keeps it in your browser until you sign out;
  see [Trust model](/docs/trust) for what that means.

## <span id="which-passkeys-work"></span>Which passkeys work

zk.money works with a passkey saved in:

- iCloud Keychain (Apple Passwords)
- Google Password Manager
- 1Password
- a YubiKey 5 security key

It refuses other passkey managers, such as Bitwarden, Proton Pass, LastPass or Windows Hello.
zk.money has not tested that they give the same secret key on every device, and a secret key that
changes would lock you out of your wallet.

A password manager syncs your passkey to your other devices, and that sync is your backup. A
security key holds the only copy: lose the key and you lose the wallet.

## <span id="reaching-your-passkey"></span>Reaching your passkey

**On a phone**, use the passkey saved on that phone, or a security key. Plug the key in, or hold it
to the phone, only after the browser asks for it. A key that is already plugged in may not be found.

**On a computer, at sign-up**, the passkey is made on your phone (scan the QR code), on a security
key, or in a password manager on the computer itself where zk.money knows that manager reads the
passkey right: Google Password Manager in Chrome (on Windows, a Mac or Linux, signed in to your Google
account), 1Password on Windows or Linux through its browser extension (in Chrome, Edge, Brave or
another Chromium browser; see
[1Password on a computer: use the browser extension](#1password-extension)), 1Password on a Mac in
Chrome, Edge, Brave or Safari 26.4 or later, through its browser extension or as the Mac's passkey
provider, or Apple Passwords in Chrome, Edge or Brave on a Mac on macOS 15.7.5 or a later macOS 15,
or on macOS 26.4.1 or later. Where 1Password is the only manager the browser can use, the sheet
opens on the QR code with a **Have 1Password?** link, unless the 1Password extension is detected, in
which case it opens on this computer. Other browsers and other Macs use the phone or a key.

**On a computer, at sign-in**, the browser offers whatever it can reach:

- a copy of your passkey on this computer: iCloud Keychain on a Mac, Google Password Manager in a
  Chrome signed in to the same Google account, or the 1Password browser extension
- your phone, through the QR code
- a security key

For zk.money Desktop, see [How to run the desktop app](/docs/desktop).

## <span id="sign-up-problems"></span>Problems at sign-up

When zk.money refuses a passkey at sign-up, the passkey may already have been saved. See
[A passkey is left over](#leftover-passkey) before you try again.

### <span id="provider-refused"></span>"That passkey provider isn't supported"

The passkey was saved in a manager zk.money does not accept. Pick one from
[Which passkeys work](#which-passkeys-work) and sign up again.

### <span id="passkey-on-this-computer"></span>"Use your phone or a security key"

You are on a computer whose browser can't save the wallet's passkey on the computer itself, and the
passkey was saved there anyway. Sign up again and choose the QR code option, or use a security key.
On Windows or Linux you can also sign up in Google Chrome, which can save the passkey on the
computer in Google Password Manager.

### <span id="save-somewhere-else"></span>"Save the passkey somewhere else"

You chose to save the passkey on this computer, but the manager that took it can't hold a wallet's
passkey here: Apple Passwords on a Mac outside the versions zk.money has measured to read the
right secret key (macOS 15.7.5 or a later macOS 15, or macOS 26.4.1 or later): on macOS 14 or
earlier Apple Passwords gives no secret key at all, and on earlier macOS 15 and macOS 26 releases it
can read the wrong one from a synced passkey, an Apple bug described under
[Your Mac's passkey does not open your wallet](#mac-wrong-key); Apple Passwords in Safari, which
doesn't tell zk.money which macOS the Mac runs, so Apple Passwords is refused there whatever the
version (Chrome on those macOS versions can save it with no QR code); or a manager the browser didn't
name, which is how some password managers' browser extensions answer. Sign up again and pick one of the managers the
card names, dismissing any other password manager's pop-up, or choose **Use my phone instead**. The
passkey that was saved stays in that manager; see [A passkey is left over](#leftover-passkey).

### <span id="no-backup"></span>"This passkey can't be backed up"

The passkey was saved somewhere that keeps it on one device only, so losing that device would lose
the wallet. Use a password manager that syncs, or a security key.

### <span id="no-key"></span>"Try a different passkey manager"

Your passkey manager did not give zk.money your secret key. Use another one from
[Which passkeys work](#which-passkeys-work).

### <span id="security-key-no-key"></span>"This device can't use that security key"

The security key gave no secret key on this device. Known causes: an iPhone older than iOS 26.4, a YubiKey
Bio, or an Android phone with out-of-date Google Play services. Update the device, or use a YubiKey 5
on another device.

### <span id="old-browser"></span>"Update this browser, or use Chrome"

On a Mac, signing up needs Safari 26 or later, or Firefox 139 or later. Older versions can still
sign in. Safari updates apart from macOS, in **System Settings > General > Software Update**. Or
sign up in Chrome, or on your phone. On an iPhone, zk.money needs iOS 18.4 or later, and shows a warning on older versions.
Update iOS in Settings, or use another device.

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

On a Mac, Chrome can use iCloud Keychain only if you allow it in **System Settings > Privacy &
Security > Passkeys Access for Web Browsers**.

If no option appears at all, update your browser.

### <span id="google-password-manager"></span>Your Google Password Manager passkey does not appear

A passkey in Google Password Manager belongs to the Google account it was saved under, often the one
on your phone. Chrome on a computer offers it only when that Chrome is signed in to the same Google
account. If you use a sync passphrase, Chrome needs it first, and it may ask for your Google Password
Manager PIN or your Android screen lock the first time. A passkey you just made can take a few
minutes to reach the computer. Scanning the QR code with your phone may also need a Chrome signed in
to that account.

iCloud Keychain passkeys do not depend on Google.

### <span id="1password-extension"></span>1Password on a computer: use the browser extension

On a computer, 1Password gives zk.money your secret key through its browser extension. On a Mac
the 1Password app can answer too, as the Mac's passkey provider (System Settings > General >
AutoFill & Passwords), and it gives the key there as well. On Windows the 1Password app can also
answer, in the Windows passkey window, and there it gives none: zk.money shows "Try a different
passkey manager". Sign in or sign up again and use the extension's pop-up instead. If you don't
have the extension, install it or turn it on and reload the page, or choose the QR code option and
use the 1Password app on your phone.

### <span id="mac-wrong-key"></span>Your Mac's passkey does not open your wallet

On macOS 15 before 15.7.5, and on macOS 26.0 to 26.3, a Mac's copy of a passkey made on an iPhone
can give the wrong secret key. This is an Apple bug. Macs updated to 15.7.5 or a later macOS 15, or
to 26.4.1 or later, read it right in our tests; 26.4.0 was not tested, so zk.money does not create a
wallet passkey in that Mac's Apple Passwords; the macOS 15 result rests on a small number of Macs.
zk.money refuses the wrong secret key, so nothing is lost, and may say "This computer is
returning the wrong key". Choose **Use my phone** and scan the QR code with your iPhone. After that
you stay signed in until you sign out or this browser clears its data (Safari clears a site's data
after about a week without a visit). Updating macOS is worth a try: later versions fixed this on
the Macs we tested. To use a security key or another passkey, choose **Show passkeys**, or **Use a
different passkey** on the unlock screen.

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
  extension's passkey option for this site, or use another browser. An out-of-date browser can also
  refuse, so update it. If it still fails, contact support.
