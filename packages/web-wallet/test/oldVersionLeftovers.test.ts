import { afterEach, describe, expect, it } from "vitest"
import { setActiveNetworkId, type WithdrawalRecord } from "@obsidion/front-core"
import { oldVersionLeftovers } from "../src/features/migration/oldVersionLeftovers"
import type { ActivityRowView } from "../src/ui/screens/activityView"

const ONE = 10n ** 18n

const savingsBurn = (localId: string, networkId: string, cents: bigint) =>
  ({
    localId,
    networkId,
    phase: "done",
    recipient: "0x00000000000000000000000000000000000000ee",
    amount: "0",
    rawAmount: ((cents * ONE) / 100n).toString(),
    startTime: 1,
    skyMove: {
      direction: "in",
      factory: "0x00000000000000000000000000000000000000f1",
      nonce: `0x${"02".repeat(32)}`,
      recipientCommitment: `0x${"01".repeat(32)}`,
    },
  } as unknown as WithdrawalRecord)

const link = (
  networkId: string,
  amount: number,
  paylinkStatus = "awaitingClaim",
  status = "success",
) =>
  ({
    status,
    paylinkStatus,
    paylinkRow: { networkId, token: { amount, price: 1 } },
  } as unknown as ActivityRowView)

afterEach(() => setActiveNetworkId(undefined))

describe("old-version leftovers", () => {
  it("counts an old version's unfinished Savings moves and unclaimed paylinks, not this version's", () => {
    setActiveNetworkId("0xNEW")
    expect(
      oldVersionLeftovers({
        moves: [],
        burns: [savingsBurn("old", "0xold", 1022n), savingsBurn("new", "0xnew", 500n)],
        rows: [
          link("0xold", 10),
          link("0xold", 2, "expired"),
          link("0xnew", 3),
          link("0xold", 4, "claimed"),
          link("0xold", 5, "awaitingClaim", "failed"),
        ],
      }),
    ).toEqual({ savings: (1022n * ONE) / 100n, links: 12n * ONE, linkCount: 2 })
  })
})
