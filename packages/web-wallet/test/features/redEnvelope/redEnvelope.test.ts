import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { RedEnvelopeView } from "@obsidion/sdk"
import {
  claimRound,
  clock,
  envelopeScene,
  groupShares,
  refundAt,
  roundAt,
} from "../../../src/features/redEnvelope/redEnvelope"

const config = {
  token: AztecAddress.ZERO,
  sender: AztecAddress.ZERO,
  total: 800n,
  shares: 8,
  unit: 1n,
  expiresAt: 1_000n,
  drandGenesis: 0n,
  settleDelay: 3n,
  message: "",
}
const state = { remaining: 500n, sharesLeft: 5, settled: 3, best: 150n, refunded: 0n }
const view = (extra: Partial<RedEnvelopeView> = {}): RedEnvelopeView => ({
  config,
  state,
  opened: [],
  pending: [],
  fromMe: false,
  ...extra,
})
/** Before the deadline, ms. */
const OPEN = 500_000

describe("envelopeScene", () => {
  const cases: [string, RedEnvelopeView, boolean, number, ReturnType<typeof envelopeScene>][] = [
    ["shares left, an account here: it opens one", view(), true, OPEN, { kind: "closed" }],
    [
      "shares left, nobody signed in: signing up opens one",
      view(),
      false,
      OPEN,
      { kind: "visitor" },
    ],
    [
      "the sender's own envelope, still open",
      view({ fromMe: true }),
      true,
      OPEN,
      { kind: "sender" },
    ],
    [
      "a claim whose block is not found yet waits with no round",
      view({ mine: { status: "pending" }, pending: [{ mine: true }] }),
      true,
      OPEN,
      { kind: "opening" },
    ],
    [
      "a claim waits for its round",
      view({
        mine: { status: "pending", targetRound: 11n },
        pending: [{ mine: true, targetRound: 11n }],
      }),
      true,
      OPEN,
      { kind: "opening", round: 11n, at: 30_000 },
    ],
    [
      "this wallet's share, the best so far",
      view({ mine: { status: "opened", amount: 150n, seq: 1 } }),
      true,
      OPEN,
      { kind: "opened", amount: 150n, best: true },
    ],
    [
      "this wallet's share, not the best",
      view({ mine: { status: "opened", amount: 40n, seq: 2 } }),
      true,
      OPEN,
      { kind: "opened", amount: 40n, best: false },
    ],
    [
      "a claim that came after the last share",
      view({ mine: { status: "opened", amount: 0n, seq: 8 } }),
      true,
      OPEN,
      { kind: "tooLate" },
    ],
    [
      "every share taken, no claim of this wallet's",
      view({ state: { ...state, remaining: 0n, sharesLeft: 0 } }),
      true,
      OPEN,
      { kind: "tooLate" },
    ],
    [
      "the deadline passed with shares unopened",
      view(),
      true,
      1_000_000,
      { kind: "expired", refundAt: 1_600_000 },
    ],
    [
      "the rest went back",
      view({ state: { ...state, remaining: 0n, refunded: 500n } }),
      true,
      2_000_000,
      { kind: "refunded", amount: 500n },
    ],
    [
      "this wallet's share shows after the deadline too",
      view({ mine: { status: "opened", amount: 40n, seq: 2 } }),
      true,
      2_000_000,
      { kind: "opened", amount: 40n, best: false },
    ],
  ]
  it.each(cases)("%s", (_name, v, account, now, scene) => {
    expect(envelopeScene(v, account, now)).toEqual(scene)
  })
})

describe("claimRound", () => {
  it("is the next settle's round when this wallet's claim is in its batch", () => {
    const pending = [
      { mine: false, targetRound: 12n },
      { mine: true, targetRound: 11n },
    ]
    expect(
      claimRound({ mine: { status: "pending", targetRound: 11n }, pending, nextRound: 12n }),
    ).toBe(12n)
  })

  it("is the claim's own round when the batch before it is full", () => {
    const pending = [
      ...Array.from({ length: 4 }, () => ({ mine: false, targetRound: 10n })),
      { mine: true, targetRound: 11n },
    ]
    expect(
      claimRound({ mine: { status: "pending", targetRound: 11n }, pending, nextRound: 10n }),
    ).toBe(11n)
  })

  it("is unset with no claim waiting", () => {
    expect(
      claimRound({ mine: { status: "opened", amount: 1n, seq: 0 }, pending: [] }),
    ).toBeUndefined()
  })
})

describe("groupShares", () => {
  it("lists the opened shares in settle order, the first biggest marked, a late claim left off", () => {
    const shares = groupShares({
      opened: [
        { seq: 0, amount: 60n, mine: false },
        { seq: 1, amount: 150n, mine: true },
        { seq: 2, amount: 150n, mine: false },
        { seq: 3, amount: 0n, mine: false },
      ],
    })
    expect(shares.map((s) => [s.seq, s.mine, s.best])).toEqual([
      [0, false, false],
      [1, true, true],
      [2, false, false],
    ])
  })
})

describe("the envelope's clocks", () => {
  it("counts down in minutes under an hour and in hours above", () => {
    expect(clock(7_000)).toBe("0:07")
    expect(clock(86_352_000)).toBe("23:59:12")
    expect(clock(-5)).toBe("0:00")
  })

  it("reads a drand round's time and the refund's grace", () => {
    expect(roundAt(config, 1n)).toBe(0)
    expect(roundAt(config, 11n)).toBe(30_000)
    expect(refundAt(config)).toBe(1_600_000)
  })
})
