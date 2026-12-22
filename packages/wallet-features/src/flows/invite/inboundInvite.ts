import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import type { AccountServiceClient, DeviceStash } from "@obsidion/front-core/headless"

const INVITE_CODE = /^[a-z0-9]{4,16}$/
const STORAGE_KEY = "webwallet.inbound-invite"
export const INBOUND_INVITE_TTL_MS = 60 * 60 * 1000
const FINAL_REFUSALS: ReadonlySet<number> = new Set([400, 403, 404, 409])

export function captureInboundInvite(
  stash: Pick<DeviceStash, "set">,
  href: string,
  now: number,
): void {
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

export interface StoredInvite {
  code: string
  at: number
}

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

export function liveInvite(invite: StoredInvite | undefined, now: number): string | undefined {
  return invite && now - invite.at < INBOUND_INVITE_TTL_MS ? invite.code : undefined
}

export function inboundInvite(stash: Pick<DeviceStash, "get">, now: number): string | undefined {
  return liveInvite(storedInvite(stash), now)
}

function forget(stash: Pick<DeviceStash, "remove">): void {
  bestEffortSync("storage.unavailable", () => stash.remove(STORAGE_KEY), undefined)
}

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
