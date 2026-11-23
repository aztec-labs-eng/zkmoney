import type { Session } from "@obsidion/front-core"
import {
  commitSecret,
  handOffAccount,
  signedInAccount,
  type CommitScope,
} from "../../session/session"
import type { SignInDeps } from "@obsidion/wallet-features/engine/identity/passkeyAccount"

/** The session a sign-in starts in on this page: its auth, device keys and page. */
export type WebSignInScope = CommitScope & Pick<Session, "page">

/** What a sign-in takes on this page: `SignInDeps` over its session holder. */
export type WebSignIn = SignInDeps<Session, WebSignInScope>

/**
 * What a sign-in takes of `session`, the one it starts in: its auth, the committed session's
 * account record, and the page's commit of a key.
 */
export const signInDeps = (
  session: WebSignInScope & Parameters<typeof signedInAccount>[0],
): WebSignIn => ({
  session,
  accounts: () => signedInAccount(session),
  commit: commitSecret,
  handOff: handOffAccount,
})
