export type ClaimStatus = "reserved" | "claimed" | "none"

export type EnterResult =
  | { entered: true; handle: string; address: string }
  /** The passkey's predicted account has no Registry record — claim first. */
  | { entered: false; reason: "unclaimed" }
  /** Claim found; the plaintext tag is needed to name it (hash-only on-chain). */
  | { entered: false; reason: "confirm" }

export type FpcStage = "deriving" | "signing" | "proving" | "submitting"

export interface XSession {
  handle: string
}

/**
 * Seam between the onboarding UI and the real rails: X OAuth session +
 * gasless NameClaim (account-service), passkey PRF account creation
 * (WebAlphaAuthService), and the ClaimFPC subscription carrying the sponsored
 * account setup. P0 ships the mock; the sandbox-wired implementation is
 * roadmap P3 (docs/07 §2).
 */
export interface OnboardingGateway {
  signInWithX(prefillHandle?: string): Promise<XSession>
  getClaimStatus(handle: string): Promise<ClaimStatus>
  /** Passkey ceremony + PRF→MSK→address derivation. */
  createPasskeyAccount(handle: string): Promise<{ address: string }>
  /**
   * Reuse an EXISTING passkey to claim a (new) tag instead of minting a fresh
   * credential: one assertion recovers the MSK, so the derived account is stable
   * across chain wipes. For returning users whose on-chain claim is gone (e.g. a
   * fresh sandbox) — avoids orphaning the old passkey + a new account each time.
   */
  reusePasskeyAccount(): Promise<{ address: string }>
  /**
   * Returning user, passkey-first: assert the passkey, re-derive the MSK, and
   * reverse-look the claim up on the L1 Registry (`users[predicted account]`).
   * A found claim re-registers the account and rebuilds the local records a
   * browser-data wipe destroyed. Only the tag's HASH lives on-chain, so the
   * plaintext still needs a source: a `handle` from the claim link / X session
   * enters directly when its hash matches; otherwise the caller follows up
   * with `confirmTag`.
   */
  enterWithPasskey(handle?: string): Promise<EnterResult>
  /** Names the recovered claim: hash-compares `handle` against the on-chain nameHash. */
  confirmTag(handle: string): Promise<{ handle: string; address: string }>
  /** Gasless NameClaim through account-service. */
  claimTag(handle: string): Promise<void>
  submitEmail(email: string): Promise<void>
  /** ClaimFPC subscribe_with_name_claim carrying the sponsored account setup batch. */
  connectFpc(handle: string, onStage: (stage: FpcStage) => void): Promise<void>
}

