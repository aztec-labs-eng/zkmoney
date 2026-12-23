# How the desktop app works

The desktop app serves the wallet from your computer. Chrome still recognizes the wallet's web address, so you can use your existing passkey.

## How Chrome recognizes the wallet

Your passkey belongs to `auth.zk.money`. Before offering it to `wallet.zk.money`, Chrome checks a list of allowed sites at `auth.zk.money`. Opening a copy of the wallet at `localhost` would not pass that check.

When you [run the desktop app](/docs/desktop), the launcher:

1. Starts an HTTPS server that only your computer can reach. The server hosts the wallet and a list that allows only `wallet.zk.money` to use the passkey.
2. Opens Chrome in a dedicated profile. In that window, Chrome sends requests for `wallet.zk.money` and `auth.zk.money` to the local server. Your regular browser still uses the public sites.
3. Tells that Chrome instance to trust the local server's certificate by its key fingerprint. It does not add a certificate to your computer's trust settings.

Your device, password manager or security key still approves each signature. The wallet uses a separate [secret key](/docs/passkeys#signing-and-secret-keys) to read your balance.

## Connections the app still makes

The wallet files come from the installer. The app checks for the current contract configuration at startup. It can use its [bundled copy](/docs/desktop#configuration) if the service is unreachable.

The wallet still contacts network providers and Oxide enclaves. The local server forwards address checks to Predicate through `wallet.zk.money`. If that connection fails, the wallet will not start a deposit or withdrawal that needs a check. See [Privacy](/docs/privacy) for what each service sees.

When you quit, the local server stops. The app keeps the Chrome profile and certificate for your next visit.
