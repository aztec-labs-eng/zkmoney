/** A link's sheet on a phone with no account signed in. */
export type SignedOutStep =
  /** Log in as the account the phone remembers, then claim or pay the link. */
  | { kind: "logIn" }
  /** No account on the phone: the browser takes the link, when it came from one. */
  | { kind: "noAccount" }

/** Where a link's sheet stands while no account is signed in: none once one is. */
export function signedOutStep(
  view: { signedIn: boolean },
  remembered: boolean,
): SignedOutStep | undefined {
  if (view.signedIn) return undefined
  return { kind: remembered ? "logIn" : "noAccount" }
}
