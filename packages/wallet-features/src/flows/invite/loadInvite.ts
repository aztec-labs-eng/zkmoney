import type { Fr } from "@aztec-labs/aztec.js/fields"
import { accountServiceFor, type Page } from "@obsidion/front-core/headless"

export interface Invite {
  code?: string
  credited: boolean
}

/** What the invite read takes of a session: its key, and the account-service its page names. */
export type InviteSession = {
  auth: { getSecretKey(): Promise<Fr | undefined> }
  page: Pick<Page, "config">
}

export async function loadInvite(session: InviteSession): Promise<Invite> {
  const secretKey = await session.auth.getSecretKey()
  if (!secretKey) return { credited: false }
  const client = accountServiceFor(session.page.config, { secretKey })
  const [code, status] = await Promise.all([client.inviteCode(), client.inviteStatus()])
  return { code, credited: status.credited > 0 }
}
