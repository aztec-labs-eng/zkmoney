# Settings

Settings controls browser preferences, passkey security, payment request filtering, deposit recovery and local data reset. Open **Settings** from the account menu at the top right on desktop, or from the account icon at the top left on a phone.

## Settings overview

- Feedback cards: **Help us improve zk.money** and **Report a bug** (also reachable via **Give feedback** in the desktop sidebar).
- General: Tag (with **Change** while eligible), **Hide balance**, **Share usage data** and Appearance (**Light** or **Dark** theme).
- Security: **Passkeys** (backup passkey setup and protection rating) and **Account activity** (checks earlier account addresses for funds after adding a backup passkey).
- Requests: **Allow requests from people not in your contacts**.
- Others and Socials: **FAQs**, **Sponsored payments**, **Limits** and **Follow us on X**.
- Advanced: Network, L2 address, **Contract addresses**, **Endpoints** (custom node for [the Aztec Network](/docs/glossary#aztec-network), old network node, Ethereum RPC and [Oxide enclave](/docs/glossary#enclave); see [Exiting zk.money](/docs/exit)), **Recover a deposit** and **Clear local data**.
- **Log out** at the bottom of the screen.

## Requests from non-contacts

Anyone who knows a user's [tag](/docs/glossary#tag) can send a [payment request](/docs/glossary#payment-request). **Allow requests from people not in your contacts** is on by default.

When enabled, requests from non-contacts go to a separate **Requests** inbox (reachable from **Settings**, **Contacts** or **Requests**) and never appear in the main Activity feed or notifications. Users can pay a request, decline it for free or select **Decline all**. Paying a request adds the sender to **Contacts**.

When disabled, non-contact requests are blocked while requests from existing contacts continue normally.

## Recover a deposit

**Recover a deposit** moves unsupported tokens or ETH stuck at a user's [deposit address](/docs/glossary#deposit-address) out to an Ethereum address. For ordinary late or capped deposits, use the exits in **Activity** instead; see [Deposit](/docs/deposit).

Sign in with the [passkey](/docs/glossary#passkey) that created the deposit address, wait for syncing to finish and connect an Ethereum mainnet wallet with ETH for gas.

1. Open **Settings**, go to Advanced and select **Recover a deposit**.
2. Enter the deposit address and stuck token address (toggle **This address is from before v6, the current version** if the address came from the previous zk.money version on the Aztec Network), then select **Continue**.
3. Enter the destination Ethereum address and connect the Ethereum wallet paying gas (the desktop app opens a browser page for this step; see [How to run the desktop app](/docs/desktop)).
4. Confirm the Ethereum transaction to recover the named token, any supported deposit tokens still at the address and any recoverable ETH.

Some deposit addresses cannot recover ETH; if zk.money reports this, select **Report a bug** in **Settings**.

## Clear local data

**Clear local data** signs every account out of this browser and deletes local wallet data. Passkeys and on-chain balances remain intact, so signing in again restores accounts, balances and payment history from the Aztec Network.

Close all other zk.money tabs before clearing, as open tabs lock the local database.

1. Open **Settings**, go to Advanced and select **Clear local data**.
2. Review the warning and select **Clear data** to confirm.

Use this option when the local database is damaged or before handing a browser to someone else. Local contacts, browser settings (including custom endpoints) and unsettled local records for in-flight tag registrations or deposits may not return after clearing. In the desktop app, deleting the app's data folder has the same effect.
