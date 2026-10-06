import { describe, expect, it } from "vitest"
import {
  EARN_DELAYED_SUBLINE,
  EARN_RECOVER_NOTE,
  apyLabel,
  durationCopy,
  earnPhaseCopy,
} from "../../../src/core/services/earn/earnCopy"
import { earnStepIndex, earnSteps } from "../../../src/core/services/earn/earnSteps"
import {
  EARN_PHASES_BY_KIND,
  EARN_TERMINAL_PHASES,
  type EarnMoveKind,
  type EarnMovePhase,
} from "../../../src/core/services/earn/types"

const KINDS = Object.keys(EARN_PHASES_BY_KIND) as EarnMoveKind[]

const ALL_PHASES: readonly EarnMovePhase[] = [
  "submitting",
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "released",
  "executingEscrow",
  "pendingClaim",
  "claimed",
  "paid",
  "recoverable",
  "recovered",
  "failed",
]

/** Every (kind, phase) pair a move can occupy. */
const PAIRS = KINDS.flatMap((kind) =>
  EARN_PHASES_BY_KIND[kind].map((phase) => [kind, phase] as const),
)

const RELEASING_PHASES: readonly EarnMovePhase[] = ["l2_mined", "awaiting_proven", "finalizing_l1"]

describe("earn phase copy", () => {
  it("has a pill, a status and a full-sentence note for every phase a kind can occupy", () => {
    for (const [kind, phase] of PAIRS) {
      const copy = earnPhaseCopy(kind, phase)
      expect(copy.pill, `${kind} ${phase}`).toBeTruthy()
      expect(copy.status, `${kind} ${phase}`).toBeTruthy()
      expect(copy.note, `${kind} ${phase}`).toMatch(/^[A-Z].*\.$/)
    }
  })

  it("throws on a pair no move can occupy", () => {
    expect(() => earnPhaseCopy("stake", "paid")).toThrow()
    expect(() => earnPhaseCopy("exit-l2", "paid")).toThrow()
    expect(() => earnPhaseCopy("exit-l1", "claimed")).toThrow()
    expect(() => earnPhaseCopy("exit-l1", "recoverable")).toThrow()
    for (const kind of KINDS) {
      for (const phase of ALL_PHASES) {
        if (EARN_PHASES_BY_KIND[kind].includes(phase)) continue
        expect(() => earnPhaseCopy(kind, phase), `${kind} ${phase}`).toThrow()
      }
    }
  })

  it("names Home as the source and Earn as the destination of a stake", () => {
    expect(earnPhaseCopy("stake", "submitting").note).toBe("The amount is still in Home.")
    for (const phase of ["l2_mined", "awaiting_proven"] as const) {
      expect(earnPhaseCopy("stake", phase).note).toBe(
        "The amount has left Home and is not yet in Earn.",
      )
    }
    expect(earnPhaseCopy("stake", "executingEscrow").note).toMatch(/send them to Earn\.$/)
    expect(earnPhaseCopy("stake", "pendingClaim").status).toBe("Crediting to Earn")
    expect(earnPhaseCopy("stake", "claimed")).toMatchObject({
      pill: "Added",
      status: "Added to Earn",
      note: "The amount is in Earn.",
    })
    expect(earnPhaseCopy("stake", "failed").note).toMatch(/The amount is still in Home\.$/)
    for (const phase of EARN_PHASES_BY_KIND.stake) {
      expect(earnPhaseCopy("stake", phase).note).not.toMatch(
        /still in Earn|left Earn|not yet in Home|is in Home\./,
      )
    }
  })

  it("names Earn as the source and Home as the destination of an exit to Home", () => {
    expect(earnPhaseCopy("exit-l2", "submitting").note).toBe("The amount is still in Earn.")
    for (const phase of ["l2_mined", "awaiting_proven"] as const) {
      expect(earnPhaseCopy("exit-l2", phase).note).toBe(
        "The amount has left Earn and is not yet in Home.",
      )
    }
    expect(earnPhaseCopy("exit-l2", "executingEscrow").status).toBe("Returning to Home")
    expect(earnPhaseCopy("exit-l2", "executingEscrow").note).toMatch(
      /deposit them back into Home\.$/,
    )
    expect(earnPhaseCopy("exit-l2", "pendingClaim").status).toBe("Crediting to Home")
    expect(earnPhaseCopy("exit-l2", "claimed")).toMatchObject({
      pill: "Done",
      status: "Back in Home",
      note: "The amount is in Home.",
    })
    expect(earnPhaseCopy("exit-l2", "failed").note).toMatch(/The amount is still in Earn\.$/)
    for (const phase of EARN_PHASES_BY_KIND["exit-l2"]) {
      expect(earnPhaseCopy("exit-l2", phase).note).not.toMatch(
        /still in Home|left Home|not yet in Earn|is in Earn\./,
      )
    }
  })

  it("pays an exit to Ethereum at the address the user chose", () => {
    expect(earnPhaseCopy("exit-l1", "submitting").note).toBe("The amount is still in Earn.")
    expect(earnPhaseCopy("exit-l1", "l2_mined").note).toBe(
      "The amount has left Earn and is not yet at the address you chose.",
    )
    expect(earnPhaseCopy("exit-l1", "paid")).toEqual({
      pill: "Paid",
      status: "Paid",
      note: "DAI was sent to the address you chose.",
    })
    for (const phase of EARN_PHASES_BY_KIND["exit-l1"]) {
      expect(earnPhaseCopy("exit-l1", phase).note).not.toMatch(/Home/)
    }
  })

  it("shows the same withdrawal words from the burn until Ethereum releases the funds", () => {
    for (const kind of KINDS) {
      expect(earnPhaseCopy(kind, "submitting")).toMatchObject({
        pill: "Pending",
        status: "Waiting for Aztec confirmation",
        proving: "Proving privately",
        expected: "usually about a minute",
      })
      for (const phase of RELEASING_PHASES) {
        expect(earnPhaseCopy(kind, phase)).toMatchObject({
          pill: "Moving",
          status: "Releasing to Ethereum",
        })
        expect(earnPhaseCopy(kind, phase).proving).toBeUndefined()
      }
      expect(earnPhaseCopy(kind, "l2_mined").expected).toBe("usually about 40 minutes")
      expect(earnPhaseCopy(kind, "finalizing_l1").expected).toBe("usually about 15 minutes")
    }
  })

  it("gives a usual time on every phase still waiting on its own, and none otherwise", () => {
    for (const [kind, phase] of PAIRS) {
      const { expected } = earnPhaseCopy(kind, phase)
      if (EARN_TERMINAL_PHASES.has(phase) || phase === "recoverable") {
        expect(expected, `${kind} ${phase}`).toBeUndefined()
      } else {
        expect(expected, `${kind} ${phase}`).toMatch(/^usually about (a minute|\d+ minutes)$/)
      }
    }
  })

  it("offers the transaction to the user only once a relayer is late", () => {
    for (const kind of KINDS) {
      expect(earnPhaseCopy(kind, "finalizing_l1").delayedNote).toBe(
        "It's taking longer than usual, so you can send that transaction yourself.",
      )
      for (const phase of ["submitting", "l2_mined", "awaiting_proven"] as const) {
        expect(earnPhaseCopy(kind, phase).delayedNote, `${kind} ${phase}`).toBeUndefined()
      }
    }
    for (const kind of ["stake", "exit-l2"] as const) {
      for (const phase of ["released", "executingEscrow"] as const) {
        expect(earnPhaseCopy(kind, phase).delayedNote).toMatch(/run the conversion yourself\.$/)
      }
      for (const phase of ["pendingClaim", "claimed", "recoverable", "recovered"] as const) {
        expect(earnPhaseCopy(kind, phase).delayedNote, `${kind} ${phase}`).toBeUndefined()
      }
    }
    expect(EARN_DELAYED_SUBLINE).toBe("Taking longer than usual")
  })

  // "Proven", "finalized" and "proving" read as the proof the device makes; the wait on Ethereum
  // must never use them.
  it("never names the wait on Ethereum after a proof", () => {
    const shown = [
      ...PAIRS.flatMap(([kind, phase]) => {
        const { proving: _proving, ...rest } = earnPhaseCopy(kind, phase)
        return Object.values(rest)
      }),
      ...KINDS.flatMap((kind) => earnSteps(kind).map((step) => step.label)),
      EARN_DELAYED_SUBLINE,
      EARN_RECOVER_NOTE,
    ].filter((word): word is string => typeof word === "string")
    for (const word of shown) {
      expect(word).not.toMatch(/prov|finali/i)
    }
  })

  it("never says recovery sends the funds back to Home", () => {
    expect(EARN_RECOVER_NOTE).toBe("Recovery sends the DAI to an Ethereum address you choose.")
    const recoveryCopy = [
      EARN_RECOVER_NOTE,
      ...(["stake", "exit-l2"] as const).flatMap((kind) => [
        ...Object.values(earnPhaseCopy(kind, "recoverable")),
        ...Object.values(earnPhaseCopy(kind, "recovered")),
      ]),
    ]
    for (const word of recoveryCopy) {
      expect(word).not.toMatch(/back (to|in) Home/i)
    }
    expect(earnPhaseCopy("stake", "recoverable")).toMatchObject({
      pill: "Needs recovery",
      status: "Needs recovery",
    })
    expect(earnPhaseCopy("exit-l2", "recovered").note).toMatch(/Ethereum address you chose\.$/)
  })
})

describe("earn ladder", () => {
  it("climbs four rungs through a conversion and three to a payout on Ethereum", () => {
    expect(earnSteps("stake").map((s) => s.label)).toEqual([
      "Sent on Aztec",
      "Releasing to Ethereum",
      "Converting to savings",
      "Added to Earn",
    ])
    expect(earnSteps("exit-l2").map((s) => s.label)).toEqual([
      "Sent on Aztec",
      "Releasing to Ethereum",
      "Returning to Home",
      "Back in Home",
    ])
    expect(earnSteps("exit-l1").map((s) => s.label)).toEqual([
      "Sent on Aztec",
      "Releasing to Ethereum",
      "Paid",
    ])
  })

  it("labels every rung after the first with the status of the phase it completes", () => {
    for (const kind of KINDS) {
      for (const step of earnSteps(kind).slice(1)) {
        expect(earnPhaseCopy(kind, step.phase).status, `${kind} ${step.phase}`).toBe(step.label)
      }
    }
  })

  it("holds one rung from the burn landing until the funds reach Ethereum", () => {
    for (const kind of KINDS) {
      const phases: EarnMovePhase[] = ["submitting", ...RELEASING_PHASES]
      expect(phases.map((p) => earnStepIndex(kind, p))).toEqual([0, 1, 1, 1])
    }
  })

  it("moves through the conversion and the claim on the deposit half", () => {
    for (const kind of ["stake", "exit-l2"] as const) {
      expect(earnStepIndex(kind, "released")).toBe(2)
      expect(earnStepIndex(kind, "executingEscrow")).toBe(2)
      expect(earnStepIndex(kind, "recoverable")).toBe(2)
      expect(earnStepIndex(kind, "pendingClaim")).toBe(3)
    }
  })

  it("puts claimed, paid and recovered past the last rung so every rung reads complete", () => {
    expect(earnStepIndex("stake", "claimed")).toBe(earnSteps("stake").length)
    expect(earnStepIndex("exit-l2", "claimed")).toBe(earnSteps("exit-l2").length)
    expect(earnStepIndex("exit-l2", "recovered")).toBe(earnSteps("exit-l2").length)
    expect(earnStepIndex("exit-l1", "paid")).toBe(earnSteps("exit-l1").length)
  })

  it("parks failed on the releasing rung", () => {
    for (const kind of KINDS) {
      expect(earnStepIndex(kind, "failed")).toBe(1)
      expect(earnStepIndex(kind, "failed")).toBeLessThan(earnSteps(kind).length)
    }
  })
})

describe("durationCopy", () => {
  it("rounds a wait to a minute, some minutes or an hour", () => {
    expect(durationCopy(0)).toBe("About a minute")
    expect(durationCopy(35_000)).toBe("About a minute")
    expect(durationCopy(2 * 60_000 - 1)).toBe("About a minute")
    expect(durationCopy(2 * 60_000)).toBe("About 2 minutes")
    expect(durationCopy(15 * 60_000)).toBe("About 15 minutes")
    expect(durationCopy(19 * 60_000 + 20_000)).toBe("About 19 minutes")
    expect(durationCopy(20 * 60_000)).toBe("About an hour")
    expect(durationCopy(57 * 60_000)).toBe("About an hour")
    expect(durationCopy(3 * 60 * 60_000)).toBe("About an hour")
  })
})

describe("apyLabel", () => {
  it("shows a yearly fraction to one decimal", () => {
    expect(apyLabel(0.055)).toBe("5.5% APY")
    expect(apyLabel(0.05)).toBe("5.0% APY")
    expect(apyLabel(0.1234)).toBe("12.3% APY")
    expect(apyLabel(0)).toBe("0.0% APY")
  })
})
