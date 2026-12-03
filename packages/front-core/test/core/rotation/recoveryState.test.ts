// @vitest-environment node
/** Where an attempt whose funding has to go back stands, as the recovery card reads it. */
import { describe, expect, it } from "vitest"
import { recoveryState } from "../../../src/core/rotation/backupRotationFlow"
import { operationIndex } from "../../../src/engine/operations/operations"
import { funding, fundingOp, signedRecord, word } from "../../__test-helpers__/backupRotation"

const NONE = operationIndex([])

describe("recoveryState", () => {
  it("holds a stranded funding until its recovery is sent, then waits on that recovery", () => {
    const stranded = signedRecord("attention", {
      attention: "stranded",
      suspended: "funded",
      fundings: [funding()],
    })
    expect(recoveryState(stranded, NONE)).toBe("held")
    expect(recoveryState({ ...stranded, recovery: { txHash: word(0xab) } }, NONE)).toBe("sent")
  })

  it("recovers a damaged record only when it cannot be cancelled", () => {
    const funded = signedRecord("attention", {
      attention: "corrupt",
      suspended: "funded",
      fundings: [funding()],
    })
    expect(recoveryState(funded, NONE)).toBe("held")
    const signed = signedRecord("attention", { attention: "corrupt", suspended: "signed" })
    expect(recoveryState(signed, NONE)).toBeUndefined()
    // A funding whose Operation the network dropped may still land until the chain passes its
    // expiry; after that the attempt can be cancelled.
    const published = { ...funded, suspended: "published" as const }
    expect(recoveryState(published, NONE)).toBe("held")
    const dropped = operationIndex([fundingOp(funding(), "failed", { cause: "dropped" })])
    expect(recoveryState(published, dropped)).toBe("held")
    const dead = { ...published, fundings: [funding({ outcome: "dead" })] }
    expect(recoveryState(dead, dropped)).toBeUndefined()
  })

  it("reads recovered once the attempt ended there, and nothing for any other attempt", () => {
    expect(recoveryState(signedRecord("recovered"), NONE)).toBe("recovered")
    for (const record of [
      signedRecord("funded", { fundings: [funding()] }),
      signedRecord("attention", { attention: "move", suspended: "rerooted" }),
      signedRecord("attention", { attention: "route", suspended: "funded" }),
      signedRecord("conflict"),
    ]) {
      expect(recoveryState(record, NONE)).toBeUndefined()
    }
  })
})
