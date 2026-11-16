// @vitest-environment node
/**
 * A backup add's move that the pay's approval authorized ahead: each covered send goes out with no
 * prompt, the batch's signature riding along only until that batch's intents note is written, and
 * whatever the approval does not cover falls back to asking.
 */
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { TxHashCallback } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  fundRotation,
  resumeRotation,
  type SendAuth,
} from "../../../src/core/rotation/backupRotationFlow"
import type { BackupRotationRecord, MovePreauth } from "../../../src/engine/backupRotations"
import { funding, OWNER, signedRecord, word } from "../../__test-helpers__/backupRotation"
import { DAI, harness, receipt, reopen } from "./rotationFlowHarness"

const INTENTS = [word(0x31), word(0x32), word(0x33)]
const LATER = [word(0x34), word(0x35)]
const transfer = (amount: bigint, nonce: number, batch = 0) => ({
  token: "tok",
  amount: amount.toString(),
  nonce: word(nonce),
  batch,
})
const preauth = (sends: MovePreauth["sends"], later = false): MovePreauth => ({
  funding: "attempt-1",
  batches: [
    { intents: INTENTS, witness: "0x5a" },
    ...(later ? [{ intents: LATER, witness: "0x5b" as const }] : []),
  ],
  sends,
})
/** The move's record once the backup is confirmed, its pay's funding swept. */
const confirmed = (over: Partial<BackupRotationRecord>) =>
  signedRecord("rerooted", { fundings: [funding({ outcome: "swept" })], ...over })
/** What each send went out with: its amount, and the auth in place of a prompt. */
const sends = (send: unknown) =>
  vi.mocked(send as (...a: unknown[]) => unknown).mock.calls.map((c) => ({
    amount: c[1],
    auth: c[4] as SendAuth | undefined,
  }))

/** A harness whose one-key balance drops by each send's amount. */
function spending(over: Parameters<typeof harness>[0] = {}) {
  const run = harness(over)
  const send = run.deps.move.send
  run.deps.move.send = vi.fn(async (...args: Parameters<typeof send>) => {
    await send(...args)
    const balance = run.world.shape.balance - args[1]
    run.world.shape = { notes: balance > 0n ? [balance] : [], depositTotal: 0n, balance }
  })
  return run
}

/** Lands every send out so far, then takes the move's next step with no prompt. */
async function landAndStep(run: ReturnType<typeof harness>) {
  for (const hash of run.world.receipts.keys())
    run.world.receipts.set(hash, receipt(TxStatus.FINALIZED))
  return resumeRotation(run.deps, (await run.store.get(OWNER))!)
}

describe("a move the pay's approval covers", () => {
  it("saves what the approval authorized with the funding's hash, and a reload reads it", async () => {
    const { deps, store, storage } = harness()
    const covered = { batches: preauth([]).batches, sends: [transfer(2n * DAI, 0x41)] }
    deps.fund = vi.fn(async (_r, _f, onTxHash) => {
      deps.node.getTxReceipt = vi.fn(async () => receipt(TxStatus.PENDING))
      await onTxHash(word(0x101), { expiresAtMs: 5000 }, covered)
    })
    await store.put(signedRecord("published"))
    const funded = (await fundRotation(deps, (await store.get(OWNER))!)).record
    const reloaded = await reopen(storage).get(OWNER)
    expect(reloaded?.preauth).toEqual({ ...covered, funding: funded.fundings[0]!.attemptId })
  })

  it("sends each covered chunk with no prompt, the pay having written its batch", async () => {
    const run = spending()
    await run.store.put(
      confirmed({ preauth: preauth([transfer(2n * DAI, 0x41), transfer(DAI, 0x42)]) }),
    )
    expect((await resumeRotation(run.deps, (await run.store.get(OWNER))!)).wait).toBe("chunk")
    expect((await landAndStep(run)).wait).toBe("chunk")
    const done = await landAndStep(run)
    expect(done.wait).toBeUndefined()
    expect(sends(run.deps.move.send)).toEqual([
      { amount: 2n * DAI, auth: { nonce: word(0x41), intents: INTENTS } },
      { amount: DAI, auth: { nonce: word(0x42), intents: INTENTS } },
    ])
  })

  it("carries a later batch's signature on its first send only", async () => {
    const run = spending({ shape: { notes: [5n * DAI], depositTotal: 0n, balance: 5n * DAI } })
    const covered = preauth(
      [transfer(2n * DAI, 0x41), transfer(2n * DAI, 0x42, 1), transfer(DAI, 0x43, 1)],
      true,
    )
    await run.store.put(confirmed({ preauth: covered }))
    await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    await landAndStep(run)
    await landAndStep(run)
    expect(sends(run.deps.move.send).map((s) => s.auth?.witness)).toEqual([
      undefined,
      "0x5b",
      undefined,
    ])
  })

  it("resumes after a reload with the covered send it had left", async () => {
    const run = harness()
    await run.store.put(
      confirmed({ preauth: preauth([transfer(2n * DAI, 0x41), transfer(DAI, 0x42)]) }),
    )
    await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    for (const hash of run.world.receipts.keys())
      run.world.receipts.set(hash, receipt(TxStatus.FINALIZED))
    run.deps.store = reopen(run.storage)
    await resumeRotation(run.deps, (await run.deps.store.get(OWNER))!)
    expect(sends(run.deps.move.send).at(-1)).toEqual({
      amount: DAI,
      auth: { nonce: word(0x42), intents: INTENTS },
    })
  })

  it("asks for an approval for a chunk whose covered send failed, such as an intent already used", async () => {
    const run = spending()
    await run.store.put(
      confirmed({ preauth: preauth([transfer(2n * DAI, 0x41), transfer(DAI, 0x42)]) }),
    )
    const send = run.deps.move.send
    let used = true
    run.deps.move.send = vi.fn(async (...args: Parameters<typeof send>) => {
      if (args[4] && used) {
        used = false
        throw new Error("the intent was already used")
      }
      return send(...args)
    })
    const failed = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    expect(failed.record.move?.runs[0]?.chunks[0]).toMatchObject({ state: "planned" })
    expect(failed.record.move?.runs[0]?.chunks[0]).not.toHaveProperty("preauth")
    // The covered send left goes first, then the failed one's chunk waits on an approval.
    await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    const asking = await landAndStep(run)
    expect(asking.wait).toBe("approval")
    await resumeRotation(run.deps, asking.record, { prompt: true })
    expect(sends(run.deps.move.send).slice(1)).toEqual([
      { amount: DAI, auth: { nonce: word(0x42), intents: INTENTS } },
      { amount: 2n * DAI, auth: undefined },
    ])
  })

  it("moves funds that arrived after paying only on an approval, once the covered sends are out", async () => {
    const run = spending({ shape: { notes: [4n * DAI], depositTotal: 0n, balance: 4n * DAI } })
    await run.store.put(
      confirmed({ preauth: preauth([transfer(2n * DAI, 0x41), transfer(DAI, 0x42)]) }),
    )
    await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    const asking = await landAndStep(run).then(() => landAndStep(run))
    expect(asking.wait).toBe("approval")
    expect(asking.record.move?.runs[0]?.chunks.map((c) => c.preauth)).toEqual([0, 1, undefined])
  })

  it("leaves the pay's batch signature off once a block holds the funding, final or not", async () => {
    const run = spending()
    run.world.receipts.set(word(30), receipt(TxStatus.CHECKPOINTED))
    await run.store.put(
      signedRecord("rerooted", {
        fundings: [funding({ expiresAtMs: 5000 })],
        preauth: preauth([transfer(2n * DAI, 0x41)]),
      }),
    )
    await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    expect(sends(run.deps.move.send)).toEqual([
      { amount: 2n * DAI, auth: { nonce: word(0x41), intents: INTENTS } },
    ])
  })

  it("plans a chunk the node refused again at once, asking for an approval", async () => {
    const run = spending()
    await run.store.put(confirmed({ preauth: preauth([transfer(2n * DAI, 0x41)]) }))
    run.deps.move.send = vi.fn(async (_t: string, _a: bigint, onTxHash: TxHashCallback) => {
      await onTxHash(word(0x1ff), { expiresAtMs: 5000 })
      throw new Error("Invalid tx: Existing nullifier")
    })
    const refused = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    const chunk = refused.record.move?.runs[0]?.chunks[0]
    expect(chunk).toMatchObject({ state: "planned" })
    expect(chunk?.txHash).toBeUndefined()
    expect(chunk?.preauth).toBeUndefined()
    expect((await resumeRotation(run.deps, refused.record)).wait).toBe("approval")
  })

  it("knows a refusal as the node's JSON-RPC client throws it, with the error body as its cause", async () => {
    const run = spending()
    await run.store.put(confirmed({ preauth: preauth([transfer(2n * DAI, 0x41)]) }))
    const message = "Invalid tx: Existing nullifier"
    run.deps.move.send = vi.fn(async (_t: string, _a: bigint, onTxHash: TxHashCallback) => {
      await onTxHash(word(0x1ff), { expiresAtMs: 5000 })
      throw new Error(message, { cause: { code: -32702, message } })
    })
    const refused = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    expect(refused.record.move?.runs[0]?.chunks[0]).toMatchObject({ state: "planned" })
    expect(refused.record.move?.runs[0]?.chunks[0]?.txHash).toBeUndefined()
  })

  it("takes a link the node refused back again at once, asking for an approval", async () => {
    const run = harness({ links: ["link-1"] })
    await run.store.put(
      confirmed({ preauth: preauth([{ link: "link-1", nonce: word(0x40), batch: 0 }]) }),
    )
    run.deps.move.refund = vi.fn(async (_l: string, onTxHash: TxHashCallback) => {
      await onTxHash(word(0x1ff), { expiresAtMs: 5000 })
      throw new Error("Invalid tx: Existing nullifier")
    })
    const refused = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    const link = refused.record.refunds?.links[0]
    expect(link).toMatchObject({ state: "planned" })
    expect(link?.txHash).toBeUndefined()
    expect((await resumeRotation(run.deps, refused.record)).wait).toBe("approval")
  })

  it("takes a covered link back with no prompt", async () => {
    const run = harness({ links: ["link-1"] })
    const covered = preauth([
      { link: "link-1", nonce: word(0x40), batch: 0 },
      transfer(3n * DAI, 0x41),
    ])
    await run.store.put(confirmed({ preauth: covered }))
    expect((await resumeRotation(run.deps, (await run.store.get(OWNER))!)).wait).not.toBe(
      "approval",
    )
    expect(vi.mocked(run.deps.move.refund).mock.calls[0]?.[3]).toEqual({
      nonce: word(0x40),
      intents: INTENTS,
    })
  })
})
