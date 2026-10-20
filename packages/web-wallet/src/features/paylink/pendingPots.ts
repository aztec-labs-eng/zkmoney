/**
 * An invitation a member has not answered yet, seen from their side: a pot that has yet to be
 * created, or a group they have yet to join. Either way the invite row in chat is the whole of
 * what they hold, so that row IS the pending entry, and it renders in Groups and pots above the
 * live ones.
 *
 * Pairing is by draft id: the invite row id carries it, and the created pot's own message lands
 * under `potLinkRequestId(draftId)`, which is what lets the real row replace the pending one
 * instead of sitting beside it. Pure so vitest covers it without storage.
 */
import { potKindOf, sanitizePotName, type PaymentRequest, type PotKind } from "@obsidion/front-core"
import { parsePotInviteRequestId, parsePotLinkRequestId } from "./potDraft"

export interface PendingPotRow {
  draftId: string
  /** The invite row this came from — the id Join and Decline act on. */
  requestId: string
  kind: PotKind
  name?: string
  /** Who is putting it together. */
  creatorTag: string
  mode?: string
  /** This member's own answer so far. */
  state: "invited" | "joined"
  createdAt: number
}

/** The created pot as it arrives in chat, before this device has ever opened it. */
export interface SharedPotLink {
  draftId: string
  fragment: string
  url: string
  kind: PotKind
  name?: string
  createdAt: number
}

/** The link's fragment, or undefined when it has none. */
export function fragmentOf(url: string): string | undefined {
  const i = url.indexOf("#")
  return i >= 0 && i < url.length - 1 ? url.slice(i + 1) : undefined
}

/** Created pots delivered to this member, newest first. */
export function sharedPotLinks(rows: PaymentRequest[]): SharedPotLink[] {
  const out: SharedPotLink[] = []
  for (const row of rows) {
    const draftId = parsePotLinkRequestId(row.id)
    const fragment = row.link ? fragmentOf(row.link) : undefined
    if (!draftId || !fragment || !row.link) continue
    out.push({
      draftId,
      fragment,
      url: row.link,
      kind: potKindOf(row),
      name: sanitizePotName(row.potName),
      createdAt: row.createdAt,
    })
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

/**
 * Invites this member is still part of: pending ones they have yet to answer and accepted ones
 * waiting on the creator. A declined or cancelled invite is gone, and so is one whose pot has
 * since arrived.
 */
export function pendingPotRows(rows: PaymentRequest[]): PendingPotRow[] {
  const created = new Set(sharedPotLinks(rows).map((l) => l.draftId))
  const byDraft = new Map<string, PendingPotRow>()
  for (const row of rows) {
    if (row.invite !== "split-pot" || row.direction !== "incoming") continue
    if (row.status !== "pending" && row.status !== "accepted") continue
    const parsed = parsePotInviteRequestId(row.id)
    if (!parsed || created.has(parsed.draftId)) continue
    // One row per draft even when a creator re-invites: the newest invite is the live one.
    const existing = byDraft.get(parsed.draftId)
    if (existing && existing.createdAt >= row.createdAt) continue
    byDraft.set(parsed.draftId, {
      draftId: parsed.draftId,
      requestId: row.id,
      kind: potKindOf(row),
      name: sanitizePotName(row.potName),
      creatorTag: row.contactTag,
      mode: row.potMode,
      state: row.status === "accepted" ? "joined" : "invited",
      createdAt: row.createdAt,
    })
  }
  return [...byDraft.values()].sort((a, b) => b.createdAt - a.createdAt)
}

/** What the row says under its title: who is putting it together and where this member stands. */
export function pendingPotSubtitle(row: PendingPotRow): string {
  const who = `@${row.creatorTag}`
  if (row.kind === "group") {
    return row.state === "joined" ? `Joined ${who}'s group` : `${who} added you to a group`
  }
  return row.state === "joined"
    ? `Joined. Starts when ${who} creates it`
    : `${who} invited you. Starts when they create it`
}

/** The row's title: its name when it has one, else what kind of thing it is. */
export function pendingPotTitle(row: Pick<PendingPotRow, "kind" | "name">): string {
  return row.name ?? (row.kind === "group" ? "Group" : "Pot")
}
