/** Guards: a backup bug report names the failure and never carries the error's message. */
import { RotationFlowError } from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"

// Before the report's endpoint is read.
vi.hoisted(() => vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.zk.test"))

import {
  backupFailure,
  LeftoverPasskeyError,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import {
  failureId,
  failureReport,
} from "@obsidion/wallet-features/flows/backupPasskey/failureReport"
import { sendErrorReport } from "../../../src/errors/shareErrorReport"
import { BACKUP_PASSKEY } from "../../support/backupAdd"
import { testAnalytics } from "../../support/analytics"

const SECRET = "0xfeedface"

afterEach(() => vi.unstubAllGlobals())

describe("a backup bug report", () => {
  it("names the step, the kind and the error, through the leftover wrapper", () => {
    const error = new RotationFlowError("not-cancellable", SECRET)
    expect(
      failureId(backupFailure(new LeftoverPasskeyError(error), "cancel", BACKUP_PASSKEY)),
    ).toBe(failureId(backupFailure(error, "cancel", BACKUP_PASSKEY)))
    expect(failureId(backupFailure(error, "cancel", BACKUP_PASSKEY))).toBe(
      "cancel/not-cancellable/RotationFlowError:not-cancellable",
    )
    expect(failureId(backupFailure("thrown", "add", BACKUP_PASSKEY))).toBe("add/unknown/string")
  })

  it("sends the failure's id and none of the error's words", async () => {
    const bodies: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        bodies.push(init.body)
        return new Response(null, { status: 201 })
      }),
    )
    const failure = backupFailure(
      new Error(`approve failed for ${SECRET}`),
      "approve",
      BACKUP_PASSKEY,
    )
    const analytics = testAnalytics()
    const diagnostics = analytics.passkeys.tracker.diagnostics(failure.error)
    expect(await sendErrorReport({ ...failureReport(failure), diagnostics }, analytics)).toBe(true)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).not.toContain(SECRET)
    expect(JSON.parse(bodies[0]!)).toMatchObject({
      message: failureId(failure),
      diagnostics: { reference: diagnostics.reference },
    })
  })
})
