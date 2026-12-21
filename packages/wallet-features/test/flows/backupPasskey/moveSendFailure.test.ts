// @vitest-environment node
/** What the rotation flow reads of a move send's failure, converted where the send is made. */
import { toFailure, WalletError, type ErrorCode } from "@obsidion/core/errors"
import { PreauthorizationMismatchError } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { moveSendFailure } from "../../../src/flows/backupPasskey/moveSendFailure"

const UNREACHABLE = new Error("the node is unreachable")

describe("moveSendFailure", () => {
  it.each<[string, unknown, boolean, ErrorCode | undefined]>([
    [
      "a cover the sdk refuses",
      new PreauthorizationMismatchError(),
      true,
      "backupPasskey.coverSpent",
    ],
    [
      "a covered intent already used",
      new Error("Existing nullifier"),
      true,
      "backupPasskey.coverSpent",
    ],
    [
      "a covered refund its send already read as spent",
      new WalletError("paylink.alreadySpent", undefined, {
        cause: new Error("Existing nullifier"),
      }),
      true,
      "backupPasskey.coverSpent",
    ],
    ["a spent note on a send with no cover", new Error("Existing nullifier"), false, undefined],
    [
      "a balance spent since planning",
      new Error("Balance too low"),
      true,
      "backupPasskey.envelopeRefused",
    ],
    [
      "gas the envelope does not fit, with no cover",
      new Error("simulation failed", { cause: new Error("out of gas") }),
      false,
      "backupPasskey.envelopeRefused",
    ],
    ["a send's own failure", UNREACHABLE, true, undefined],
  ])("reads %s", (_case, err, covered, code) => {
    const failure = moveSendFailure(err, covered)
    if (code === undefined) expect(failure).toBe(err)
    else expect(toFailure(failure).code).toBe(code)
  })
})
