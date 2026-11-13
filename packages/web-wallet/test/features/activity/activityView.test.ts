// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Feed, FeedItem, MoveItem } from "@obsidion/front-core"
import { selectActivityList, type ActivityChip } from "../../../src/features/activity/activityView"

const item = (id: string, kind: string, role?: string) =>
  ({ id, kind, role, ts: 0, direction: "in", pending: false } as unknown as FeedItem)

const tx = item("tx", "tx")
const move = item("move", "move")
const incoming = item("incoming", "request", "incoming")
const link = item("link", "request", "outgoingLink")
const older = item("older", "request", "outgoingContact")
const saved = { ...move, id: "saved" } as MoveItem

const feed: Pick<Feed, "items" | "savings"> = {
  items: [tx, incoming, move, link, older],
  savings: { items: [saved], hydrated: true },
}
// The rows read so far reach every item but the oldest request.
const paged = [tx, incoming, move, link]

describe("selectActivityList", () => {
  it.each<[ActivityChip, "main" | "savings", string[]]>([
    ["all", "main", ["tx", "incoming", "move", "link"]],
    ["wallet", "main", ["tx", "move"]],
    ["requests", "main", ["incoming", "link", "older"]],
    ["savings", "savings", ["saved"]],
  ])("%s lists %s's items", (chip, account, ids) => {
    const list = selectActivityList(feed, paged, chip)
    expect(list.account).toBe(account)
    expect(list.items.map((i) => i.id)).toEqual(ids)
  })
})
