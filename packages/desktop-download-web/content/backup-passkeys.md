# Backup passkeys

A backup passkey is a second passkey for your wallet. It opens your wallet just like your first one, on any device. If you lose one, sign in with the other. A wallet can have two passkeys: your first passkey and one backup.

## <span id="where-to-keep-it"></span>Where to keep it

Keep your backup somewhere different from your first passkey, so one loss can't take both. For example, use a second YubiKey kept in a drawer, or a password manager if your first passkey is on a security key. zk.money refuses a backup saved in the same place as your first passkey.

A synced passkey is worth backing up too. Sync helps if you lose a device, but a separate backup still gets you in if you lose access to your password manager account. Protect that account with two-factor authentication.

Windows Hello on Windows 11 and Samsung Pass on an Android phone can hold a backup as well. See [Which passkeys work](/docs/passkeys#which-passkeys-work) for the full list.

## <span id="at-sign-up"></span>Add one when you sign up

Once your passkey is ready, zk.money offers a backup passkey. Choose **Add** and save it somewhere else. It's free during sign-up. You can skip it and add one later.

## <span id="later"></span>Add one later

In **Settings**, open **Passkeys** and choose **Add a backup passkey**.

- Sign in with your first passkey. Only it can add a backup. Settings calls it your sign-up passkey.
- Adding a backup later has a fee. zk.money shows the cost and how long it takes before you start, and you need that much in your balance.
- zk.money tells you if something has to finish first, such as a withdrawal or a Savings move.

You save the backup passkey, then approve with your first passkey when asked. zk.money does the rest. Keep it open until it finishes.

### <span id="new-address"></span>Your account moves to a new address

A backup passkey becomes part of your account, so adding one later gives your account a new address. zk.money moves your balance and your Savings there for you. Your tag stays the same.

- Open paylinks are cancelled, and the money in them comes back to your balance.
- Request links you made before stop working. Make new ones.
- Sending, withdrawing, Savings and paylinks pause until the move finishes.
- Other devices signed in to your wallet follow the move on their own.
- Money sent later to your old address, such as to a deposit address you shared before, is still yours. Open **Settings > Account history** and choose **Check for old funds** to move it. This needs your first passkey.

## <span id="signing-in"></span>Signing in with your backup

Sign in as usual and pick your backup passkey. It opens the same wallet, with the same balance and Activity.

If your backup is on a security key and you lose the key, your first passkey still opens the wallet. The same goes the other way round.

**Settings > Passkeys** shows how well your account is protected. It reads **Excellent** once you have a backup passkey.
