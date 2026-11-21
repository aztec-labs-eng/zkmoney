/**
 * The web wallet that creates an account for each passkey domain. The app has no sign-up of its own
 * yet, and a passkey made there signs in here: the app asks for passkeys of the same domain.
 */
const WEB_WALLETS: Record<string, string> = {
  "staging.zk.money": "https://wallet.staging.zk.money",
  "auth.zk.money": "https://wallet.zk.money",
}

/** Where "Create an account" goes, or undefined for a build with no web wallet, such as a sandbox's. */
export const signUpUrl = (passkeyDomain: string | undefined): string | undefined =>
  passkeyDomain === undefined ? undefined : WEB_WALLETS[passkeyDomain]
