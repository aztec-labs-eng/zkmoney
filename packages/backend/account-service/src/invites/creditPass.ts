import type { PgInviteStore } from "./PgInviteStore.js"

export const INVITE_CREDIT_INTERVAL_MS = 300_000

/** Credits each pending referral whose invitee holds a name, after dropping expired ones. Returns
 * the number credited. */
export async function runInviteCreditPass(
  store: PgInviteStore,
  inviteeRegistered: (subject: string) => Promise<boolean>,
): Promise<number> {
  await store.deleteExpiredPending()
  let credited = 0
  for (const invitee of await store.pendingInvitees()) {
    if ((await inviteeRegistered(invitee)) && (await store.credit(invitee))) credited++
  }
  return credited
}
