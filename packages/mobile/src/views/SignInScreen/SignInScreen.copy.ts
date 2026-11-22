export const copy = {
  title: "Money that moves privately",
  lead: "Pay, get paid and save onchain. Your balance and transactions are private by default.",
  logIn: "Log in",
  /** The remembered account's sign-in. */
  logInAs: (tag: string) => `Log in as @${tag}`,
  /** Beside the remembered account's: any passkey, on this phone or another device. */
  anotherPasskey: "Use another passkey",
  terms: "TERMS AND CONDITIONS",
  privacy: "PRIVACY POLICY",
  signingIn: "Signing in…",
  /** A build with no way to ask for a passkey. */
  unavailable: "This build can't ask for a passkey yet.",
  /** A development build that signs in with a test passkey's recorded answer. */
  testPasskey: "Development build: signs in with the test passkey.",
  /** After a sign-out whose delete failed. */
  dataStayed: "You're logged out, but the app couldn't remove the account's data from this phone.",
}
