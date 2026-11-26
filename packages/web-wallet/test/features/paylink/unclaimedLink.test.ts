// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { FeedItem } from "@obsidion/front-core"
import { isOutstandingLink } from "../../../src/features/paylink/unclaimedLink"

const link = (id: string, paylinkStatus: string, funding = "settled") =>
  ({
    id,
    ts: 0,
    direction: "out",
    pending: false,
    kind: "link",
    paylinkStatus,
    funding,
  } as unknown as FeedItem)

describe("the Paylinks page's links", () => {
  it("keeps the funded links nobody has claimed or refunded, expired ones included", () => {
    const links = [
      link("unclaimed", "awaitingClaim"),
      link("expired", "expired"),
      link("claimed", "claimed"),
      link("refunded", "refunded"),
      link("migrated", "migrated"),
      link("unfunded", "awaitingClaim", "failed"),
      link("unfundedExpired", "expired", "failed"),
    ]
    expect(links.filter(isOutstandingLink).map((i) => i.id)).toEqual(["unclaimed", "expired"])
  })
})
