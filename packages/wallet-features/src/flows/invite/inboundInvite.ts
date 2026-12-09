import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import type { AccountServiceClient, DeviceStash } from "@obsidion/front-core/headless"

/** A code's shape; account-service checks the exact format. A tag invite (`@tag`) names none. */
const INVITE_CODE = /^[a-z0-9]{4,16}$/
const STORAGE_KEY = "webwallet.inbound-invite"
/** How long an invite link's code waits for the signup it brought. */
export const INBOUND_INVITE_TTL_MS = 60 * 60 * 1000
/** Refusals that will not change on a retry: a malformed or unknown code, the user's own, or an
 *  invitee already registered. */
const FINAL_REFUSALS: ReadonlySet<number> = new Set([400, 403, 404, 409])

/** Keeps the code from `href`'s `?invite=`; runs before routing, which can drop the query. */
export function captureInboundInvite(
  stash: Pick<DeviceStash, "set">,
  href: string,
  now: number,
): void {
  // Without storage the invite is not credited.
  bestEffortSync(
    "storage.unavailable",
    () => {
      const code = new URL(href).searchParams.get("invite")
      if (code && INVITE_CODE.test(code)) {
        stash.set(STORAGE_KEY, JSON.stringify({ code, at: now }))
      }
    },
    undefined,
  )
}

/** An invite link's code, and when this device kept it. */
export interface StoredInvite {
  code: string
  at: number
}

/** The invite code this device keeps; undefined when there is none or it can't be read. */
export function storedInvite(stash: Pick<DeviceStash, "get">): StoredInvite | undefined {
  const raw = bestEffortSync("storage.unavailable", () => stash.get(STORAGE_KEY), null)
  if (!raw) return undefined
  try {
    const { code, at } = JSON.parse(raw) as StoredInvite
    return INVITE_CODE.test(code) ? { code, at } : undefined
  } catch {
    return undefined
  }
}

/** The kept invite's code while its hour runs at `now`. */
export function liveInvite(invite: StoredInvite | undefined, now: number): string | undefined {
  return invite && now - invite.at < INBOUND_INVITE_TTL_MS ? invite.code : undefined
}

export function inboundInvite(stash: Pick<DeviceStash, "get">, now: number): string | undefined {
  return liveInvite(storedInvite(stash), now)
}

function forget(stash: Pick<DeviceStash, "remove">): void {
  // Without storage there is nothing to forget.
  bestEffortSync("storage.unavailable", () => stash.remove(STORAGE_KEY), undefined)
}

/**
 * Names the invite link's code as this signup's inviter. account-service refuses once the invitee
 * is registered, so a signup calls it before its tag registers; the credit lands when it does. A
 * final refusal drops the code, anything else keeps it for the next claim.
 */
export async function attributeInboundInvite(
  stash: Pick<DeviceStash, "get" | "remove">,
  client: Pick<AccountServiceClient, "attributeInvite">,
  now: number,
): Promise<void> {
  const code = inboundInvite(stash, now)
  if (!code) return
  const settled = await bestEffort(
    "invite.unattributed",
    client.attributeInvite(code).then(
      () => true,
      (err: unknown) => {
        // An account-service refusal's status, read by its code alone: main.tsx imports this
        // module, and the boot bundle stays free of front-core.
        const refusal = err as { code?: unknown; data?: { status?: unknown } } | undefined
        if (
          refusal?.code === "accountService.refused" &&
          FINAL_REFUSALS.has(Number(refusal.data?.status))
        )
          return true
        throw err
      },
    ),
  )
  if (settled) forget(stash)
}
