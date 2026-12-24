import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import {
  RELAY_EXPIRY_MARGIN_MS,
  SWEEP_OVERDUE_MS,
  mergeRelays,
  relaysOwed,
  type BroadcastRelay,
} from "../../../src/engine/deposits/broadcastRelays"

const NOW = 1_700_000_000_000
const A = "0x00000000000000000000000000000000000000aa" as Address
const B = "0x00000000000000000000000000000000000000bb" as Address
const ID_1 = `0x${"01".repeat(32)}` as Hex
const ID_2 = `0x${"02".repeat(32)}` as Hex

const relay = (token: Address, requestId: Hex, over: Partial<BroadcastRelay> = {}) => ({
  token,
  requestId,
  requestedAt: NOW,
  deadline: NOW / 1000 + 86_400,
  attempt: 0,
  ...over,
})
const none = () => false

describe("relaysOwed", () => {
  it.each<
    [string, BroadcastRelay[] | undefined, Hex[], number, { token: Address; attempt: number }[]]
  >([
    [
      "asks every held token of a broadcast with no requests on record",
      undefined,
      [],
      NOW,
      [
        { token: A, attempt: 0 },
        { token: B, attempt: 0 },
      ],
    ],
    [
      "asks nothing while a relayer has its time to run each request",
      [relay(A, ID_1), relay(B, ID_2)],
      [],
      NOW + SWEEP_OVERDUE_MS - 1,
      [],
    ],
    [
      "asks a second time once a first request is late, and no third while that one can run",
      [relay(A, ID_1), relay(B, ID_2, { attempt: 1 })],
      [],
      NOW + SWEEP_OVERDUE_MS,
      [{ token: A, attempt: 1 }],
    ],
    [
      "asks afresh for a token whose request ran",
      [relay(A, ID_1, { attempt: 2 }), relay(B, ID_2)],
      [ID_1],
      NOW,
      [{ token: A, attempt: 0 }],
    ],
    [
      "asks as the next attempt for a token whose request expired",
      [relay(A, ID_1, { attempt: 1, deadline: NOW / 1000 - 3_600 }), relay(B, ID_2)],
      [],
      NOW,
      [{ token: A, attempt: 2 }],
    ],
    [
      "still counts on a request for a margin past its deadline",
      [relay(A, ID_1, { deadline: NOW / 1000 }), relay(B, ID_2)],
      [],
      NOW + RELAY_EXPIRY_MARGIN_MS,
      [],
    ],
    [
      "gives a request up once the margin is over",
      [relay(A, ID_1, { deadline: NOW / 1000 }), relay(B, ID_2)],
      [],
      NOW + RELAY_EXPIRY_MARGIN_MS + 1,
      [{ token: A, attempt: 1 }],
    ],
  ])("%s", (_name, relays, ran, now, owed) => {
    expect(relaysOwed(relays, [A, B], (id) => ran.includes(id), now)).toEqual(owed)
  })

  it("matches a held token to its request whatever the case of either", () => {
    const upper = A.toUpperCase().replace("0X", "0x") as Address
    expect(relaysOwed([relay(A, ID_1)], [upper], none, NOW)).toEqual([])
  })
})

describe("mergeRelays", () => {
  it("keeps the latest request of each token", () => {
    const earlier = [relay(A, ID_1), relay(B, ID_2)]
    const next = relay(A, `0x${"03".repeat(32)}`, { attempt: 1 })
    expect(mergeRelays(earlier, [next])).toEqual([relay(B, ID_2), next])
    expect(mergeRelays(undefined, [next])).toEqual([next])
  })
})
