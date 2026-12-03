// @vitest-environment node
/** The screens of a move the pay's approval authorized: no prompt where it covers a send, a prompt where not. */
import type {
  BackupRotationRecord,
  MoveChunkRecord,
  MovePreauth,
  OperationRecord,
} from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  offersClose,
  promptsLeft,
  selectBackupScreen,
  type BackupScreen,
  type BackupScreenPasskey,
} from "../../../src/flows/backupPasskey/backupScreen"
import {
  funding,
  signedRecord,
  word,
} from "../../../../front-core/test/__test-helpers__/backupRotation"

/** No passkey failure: these screens read none. */
const PASSKEY: BackupScreenPasskey = {
  isCancelled: () => false,
  written: () => false,
  backupRefusal: () => undefined,
  providerName: () => undefined,
}
/** The funding the pay sent: still landing, or `swept` as the driver last read it. */
const sent = (outcome?: "swept") => ({ fundings: [funding(outcome ? { outcome } : {})] })

/** The sends the pay's first signature covers, its further prompt closed: later moves ask. */
const PARTIAL: MovePreauth = {
  funding: "attempt-1",
  batches: [{ intents: [word(1), word(2), word(3)], witness: "0x01" }],
  sends: [
    { token: "tok", amount: "2", nonce: word(4), batch: 0 },
    { token: "tok", amount: "1", nonce: word(5), batch: 0 },
  ],
}
/** The same sends as the whole plan the pay approved. */
const PREAUTH: MovePreauth = { ...PARTIAL, complete: true }
const chunk = (over: Partial<MoveChunkRecord>): MoveChunkRecord => ({
  token: "tok",
  amount: "1",
  ...over,
})
/** A try's Operation with its hash out. */
const sentOp = (operationId: string): OperationRecord => ({
  operationId,
  flow: "backup-move",
  summary: "",
  state: "sent",
  startedAt: 0,
  txHash: word(9),
})
const run = (chunks: MoveChunkRecord[]) => ({
  move: { runs: [{ plannedAt: 1, m: chunks.length, depositBound: false, chunks }] },
})
const screenOf = (
  record: BackupRotationRecord,
  wait?: "approval",
  ops: OperationRecord[] = [],
): BackupScreen =>
  selectBackupScreen({
    keys: { keys: [], count: 0 },
    saved: record,
    operations: { records: ops, loaded: true, failed: false },
    drive: { record, resume: wait ? { wait } : {}, approving: false },
    deps: "ready",
    passkey: PASSKEY,
    addable: true,
    laptop: false,
    busy: false,
    cancelled: false,
    now: 0,
  })
const progress = (screen: BackupScreen) => {
  if (screen.id !== "adding" && screen.id !== "finish") throw new Error(screen.id)
  return screen.progress
}

describe("a move the pay's approval authorized", () => {
  it("says so while the add waits on the network, and asks for nothing", () => {
    const waiting = screenOf(signedRecord("funded", { preauth: PREAUTH, ...sent() }))
    expect(waiting).toMatchObject({ id: "adding", progress: { step: 3, automatic: true } })
    // An earlier build's record, or a pay whose moves could not be planned, keeps the prompted move.
    const prompted = progress(screenOf(signedRecord("funded", sent())))
    expect(prompted).not.toHaveProperty("automatic")
  })

  it("leaves the move to ask where the pay's approval covers only part of the plan", () => {
    const waiting = screenOf(signedRecord("funded", { preauth: PARTIAL, ...sent() }))
    expect(progress(waiting)).not.toHaveProperty("automatic")
    expect(progress(waiting)).toMatchObject({ step: 3 })
    const moving = screenOf(
      signedRecord("moved", {
        preauth: PARTIAL,
        ...sent("swept"),
        ...run([chunk({ amount: "2", preauth: 0 }), chunk({ preauth: 1 }), chunk({})]),
      }),
    )
    expect(progress(moving)).not.toHaveProperty("automatic")
    expect(progress(moving)).toMatchObject({ step: 4 })
    expect(promptsLeft(progress(moving))).toBe(1)
  })

  it("keeps Close back while a partly approved plan's covered refunds go out before its run", () => {
    const record = signedRecord("rerooted", {
      preauth: {
        ...PARTIAL,
        sends: [{ link: "link-1", nonce: word(6), batch: 0 }, ...PARTIAL.sends],
      },
      ...sent("swept"),
      refunds: {
        links: [{ link: "link-1", operationId: "op-link", expiresAtMs: 5000, preauth: 0 }],
      },
    })
    const screen = screenOf(record, undefined, [sentOp("op-link")])
    expect(promptsLeft(progress(screen))).toBe("several")
    expect(offersClose(screen)).toBe(false)
  })

  it("offers Close while every send left rides the approval", () => {
    const record = signedRecord("moved", {
      preauth: PREAUTH,
      ...sent("swept"),
      ...run([chunk({ amount: "2", checkpointed: true, preauth: 0 }), chunk({ preauth: 1 })]),
    })
    const screen = screenOf(record)
    expect(promptsLeft(progress(screen))).toBe(0)
    expect(offersClose(screen)).toBe(true)
  })

  it.each([
    // Funds that arrived after paying, cut into a chunk no intent covers.
    ["a chunk past the plan", [chunk({ preauth: 0 }), chunk({})]],
    // A covered send that failed gives its chunk up to a prompt.
    [
      "a covered send that failed",
      [chunk({ amount: "2", checkpointed: true, preauth: 0 }), chunk({})],
    ],
  ])("asks for an approval for %s", (_, chunks) => {
    const record = signedRecord("moved", {
      preauth: PREAUTH,
      ...sent("swept"),
      ...run(chunks),
    })
    const screen = screenOf(record, "approval")
    expect(promptsLeft(progress(screen))).toBe(1)
    expect(screen).toMatchObject({ id: "finish", ask: "approve" })
    expect(offersClose(screen)).toBe(false)
  })
})
