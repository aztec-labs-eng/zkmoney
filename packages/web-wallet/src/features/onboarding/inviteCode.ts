import { AccountServiceError, INVITE_CODE, type AccountServiceClient } from "@obsidion/front-core"

const CODE_KEY = "obsidion.invite-code"

/** Keeps a friend's invite code for this tab's signup. False when the code is malformed. */
export function stashInviteCode(code: string): boolean {
  if (!INVITE_CODE.test(code)) return false
  try {
    window.sessionStorage.setItem(CODE_KEY, code)
  } catch {
    return false
  }
  return true
}

/** Credits the stashed code's inviter. A refused code is dropped; an unreachable service keeps it. */
export async function attributeStashedInvite(
  client: () => Pick<AccountServiceClient, "attributeInvite">,
): Promise<void> {
  let code: string | null
  try {
    code = window.sessionStorage.getItem(CODE_KEY)
  } catch {
    return
  }
  if (!code) return
  try {
    await client().attributeInvite(code)
  } catch (err) {
    if (!(err instanceof AccountServiceError) || err.status >= 500 || err.status === 429) return
  }
  window.sessionStorage.removeItem(CODE_KEY)
}
