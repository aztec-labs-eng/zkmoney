/**
 * Guards: a backup bug report names the failure, carries the passkey snapshot of the attempt it
 * ended, and never carries the error's message.
 */
import { testErrors } from "../../support/errors"
import { WalletError } from "@obsidion/core/errors"
import { afterEach, describe, expect, it, vi } from "vitest"

// Before the report's endpoint is read.
vi.hoisted(() => vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.zk.test"))

import { backupFailure } from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import {
  failureId,
  sendFailureReport,
} from "@obsidion/wallet-features/flows/backupPasskey/failureReport"
import { browserHost } from "../../../src/app/browserHost"
import { currentSession } from "../../../src/session/currentSession"
import { BACKUP_PASSKEY } from "../../support/backupAdd"
import { testAnalytics } from "../../support/analytics"

const SECRET = "0xfeedface"

afterEach(() => vi.unstubAllGlobals())

describe("a backup bug report", () => {
  it("names the step, the kind and the error, through the leftover wrapper", () => {
    const error = new WalletError("backupPasskey.notCancellable", SECRET)
    const leftover = new WalletError("backupPasskey.passkeyLeftover", undefined, { cause: error })
    expect(failureId(backupFailure(leftover, "cancel", BACKUP_PASSKEY))).toBe(
      failureId(backupFailure(error, "cancel", BACKUP_PASSKEY)),
    )
    expect(failureId(backupFailure(error, "cancel", BACKUP_PASSKEY))).toBe(
      "cancel/not-cancellable/WalletError:backupPasskey.notCancellable",
    )
    expect(failureId(backupFailure("thrown", "add", BACKUP_PASSKEY))).toBe("add/unknown/string")
  })

  it("sends the failure's id, the attempt's snapshot and none of the error's words", async () => {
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
    expect(
      await sendFailureReport(
        browserHost(currentSession(), testAnalytics(), testErrors().report).errors,
        failure,
      ),
    ).toBe(true)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).not.toContain(SECRET)
    expect(JSON.parse(bodies[0]!)).toMatchObject({
      message: failureId(failure),
      diagnostics: {
        reference: testAnalytics().passkeys.tracker.diagnostics(failure.error).reference,
      },
    })
  })
})
