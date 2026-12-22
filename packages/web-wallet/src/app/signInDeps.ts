import type { Session } from "@obsidion/front-core"
import { commitSecret, handOffAccount, signedInAccount, type CommitScope } from "../session/session"
import type { SignInDeps } from "@obsidion/wallet-features/flows/identity/passkeyAccount"

export type WebSignInScope = CommitScope & Pick<Session, "page">

export type WebSignIn = SignInDeps<Session, WebSignInScope>

export const signInDeps = (
  session: WebSignInScope & Parameters<typeof signedInAccount>[0],
): WebSignIn => ({
  session,
  accounts: () => signedInAccount(session),
  commit: commitSecret,
  handOff: handOffAccount,
})
