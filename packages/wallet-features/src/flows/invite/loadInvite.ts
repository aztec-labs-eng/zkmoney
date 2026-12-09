import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  accountServiceFor,
  type Page,
  type QueryEntry,
  type QueryFactory,
} from "@obsidion/front-core/headless"

/** How often a shown invite is read again, until a referral is credited. */
export const INVITE_POLL_MS = 60_000

export interface Invite {
  code?: string
  credited: boolean
}

/** What the invite read takes of a session: its key, and the account-service its page names. */
export type InviteSession = {
  auth: { getSecretKey(): Promise<Fr | undefined> }
  page: Pick<Page, "config" | "now">
}

export async function loadInvite(session: InviteSession): Promise<Invite> {
  const secretKey = await session.auth.getSecretKey()
  if (!secretKey) return { credited: false }
  const client = accountServiceFor(session.page.config, { secretKey }, session.page.now)
  const [code, status] = await Promise.all([client.inviteCode(), client.inviteStatus()])
  return { code, credited: status.credited > 0 }
}

/**
 * The session's invite. A friend's deposit lands while it shows or while the tab is away, so it
 * is read again every minute and on each return, until a referral is credited.
 */
export function sessionInvite(query: QueryFactory, session: InviteSession): QueryEntry<Invite> {
  return query<[], Invite>("invite", {
    load: () => loadInvite(session),
    poll: INVITE_POLL_MS,
    final: (invite) => invite.credited,
  })()
}
