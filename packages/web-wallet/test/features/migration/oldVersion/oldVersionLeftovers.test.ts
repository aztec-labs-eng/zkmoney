import { describe, expect, it } from "vitest"
import type { FeedItem } from "@obsidion/front-core"
import { oldVersionLeftovers } from "../../../../src/features/migration/oldVersionLeftovers"

const ONE = 10n ** 18n

const link = (
  networkId: string,
  amount: number,
  paylinkStatus = "awaitingClaim",
  status = "success",
) =>
  ({
    kind: "tx",
    paylinkStatus,
    tx: { action: "Pay To Email", status, networkId, token: { amount, price: 1 } },
  } as unknown as FeedItem)

describe("old-version leftovers", () => {
  it("counts an old version's unclaimed paylinks, not this version's", () => {
    expect(
      oldVersionLeftovers({
        items: [
          link("0xold", 10),
          link("0xold", 2, "expired"),
          link("0xnew", 3),
          link("0xold", 4, "claimed"),
          link("0xold", 5, "awaitingClaim", "failed"),
        ],
        network: "0xNEW",
      }),
    ).toEqual({
      links: 12n * ONE,
      linkCount: 2,
    })
  })
})
