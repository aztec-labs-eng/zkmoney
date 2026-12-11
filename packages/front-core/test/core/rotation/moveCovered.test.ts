// @vitest-environment node
/**
 * A backup add's move that the pay's approval authorized ahead: each covered send goes out with no
 * prompt, the batch's signature riding along only until that batch's intents note is written, and
 * whatever the approval does not cover falls back to asking.
 */
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { TxRejectedError, type TxHashCallback } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  fundRotation,
  resumeRotation,
  retryMove,
  type SendAuth,
} from "../../../src/core/rotation/backupRotationFlow"
import type { BackupRotationRecord, MovePreauth } from "../../../src/engine/backup/backupRotations"
import { WalletError } from "../../../src/engine/errors"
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
const coverSpent = (detail: string) => new WalletError("backupPasskey.coverSpent", detail)
/** The node's refusal of the hash a covered send got, its intent spent, as the flow's deps throw it. */
const rejection = () =>
  new WalletError("backupPasskey.coverSpent", "Existing nullifier", {
    cause: new TxRejectedError(word(0x1ff), new Error("Invalid tx: Existing nullifier"), [
      "Existing nullifier",
    ]),
  })

/**
 * A harness whose node keeps the cover's rules, as the sandbox test pins them on the account: a
 * batch's intents note is written once, by the send carrying its signature, and refused written
 * again; a send without the signature is refused while its batch's note is unwritten; an intent is
 * used once. The pay wrote the batches in `written`. Each transfer drops the one-key balance, and
 * one above it is refused as the token refuses it.
 */
function node(over: Parameters<typeof harness>[0] = {}, written: string[][] = [INTENTS]) {
  const run = harness(over)
  const notes = new Set(written.map((intents) => intents.join()))
  const used = new Set<string>()
  const cover = (auth: SendAuth | undefined) => {
    if (!auth) return
    const note = auth.intents.join()
    if (used.has(auth.nonce)) throw coverSpent("the intent is already used")
    if (auth.witness && notes.has(note)) throw coverSpent("the intents note is written again")
    if (!auth.witness && !notes.has(note)) throw new Error("no intents note to read")
    notes.add(note)
    used.add(auth.nonce)
  }
  const sent = async (onTxHash: TxHashCallback) => {
    const hash = word(0x100 + ++run.world.hashes)
    run.world.receipts.set(hash, receipt(TxStatus.PENDING))
    await onTxHash(hash, { expiresAtMs: 5000 })
  }
  run.deps.move.send = vi.fn(
    run.asSend(async (_t, amount, onTxHash, _signal, auth) => {
      if (amount > run.world.shape.balance)
        throw new WalletError("backupPasskey.envelopeRefused", "Balance too low")
      cover(auth)
      await sent(onTxHash)
      const balance = run.world.shape.balance - amount
      run.world.shape = { notes: balance > 0n ? [balance] : [], depositTotal: 0n, balance }
    }),
  )
  run.deps.move.refund = vi.fn(
    run.asRefund(async (_l, onTxHash, _signal, auth) => {
      cover(auth)
      await sent(onTxHash)
    }),
  )
  return { ...run, used }
}

/** Lands every send out so far, then takes the move's next step with no prompt. */
async function landAndStep(run: ReturnType<typeof harness>) {
  for (const hash of run.world.receipts.keys())
    run.world.receipts.set(hash, receipt(TxStatus.FINALIZED))
  return resumeRotation(run.deps, (await run.store.get(OWNER))!)
}

/** Each chunk of the move's run as it reads now: its state and the covered send it rides. */
const chunks = (run: ReturnType<typeof harness>, record: BackupRotationRecord | undefined) =>
  Promise.all(
    (record?.move?.runs.at(-1)?.chunks ?? []).map(async (c) => [
      (await run.joined(c)).state,
      c.preauth,
    ]),
  )

describe("a move the pay's approval covers", () => {
  it("saves what the approval authorized with the funding's hash, and a reload reads it", async () => {
    const { deps, store, storage } = harness()
    const covered = {
      batches: preauth([]).batches,
      sends: [transfer(2n * DAI, 0x41)],
      complete: true as const,
    }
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
    const run = node()
    await run.store.put(
      confirmed({ preauth: preauth([transfer(2n * DAI, 0x41), transfer(DAI, 0x42)]) }),
    )
    expect((await resumeRotation(run.deps, (await run.store.get(OWNER))!)).wait).toBe("chunk")
    expect((await landAndStep(run)).wait).toBe("chunk")
    const done = await landAndStep(run)
    expect(done.wait).toBeUndefined()
    expect(await chunks(run, await run.store.get(OWNER))).toEqual([
      ["mined", 0],
      ["mined", 1],
    ])
  })

  it("carries a later batch's signature on its first send only", async () => {
    const run = node({ shape: { notes: [5n * DAI], depositTotal: 0n, balance: 5n * DAI } })
    const covered = preauth(
      [transfer(2n * DAI, 0x41), transfer(2n * DAI, 0x42, 1), transfer(DAI, 0x43, 1)],
      true,
    )
    await run.store.put(confirmed({ preauth: covered }))
    await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    await landAndStep(run)
    await landAndStep(run)
    expect((await landAndStep(run)).wait).toBeUndefined()
    expect(await chunks(run, await run.store.get(OWNER))).toEqual([
      ["mined", 0],
      ["mined", 1],
      ["mined", 2],
    ])
  })

  it("resumes after a reload with the covered send it had left", async () => {
    const run = node()
    await run.store.put(
      confirmed({ preauth: preauth([transfer(2n * DAI, 0x41), transfer(DAI, 0x42)]) }),
    )
    await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    for (const hash of run.world.receipts.keys())
      run.world.receipts.set(hash, receipt(TxStatus.FINALIZED))
    run.deps.store = reopen(run.storage)
    const resumed = await resumeRotation(run.deps, (await run.deps.store.get(OWNER))!)
    expect(resumed.wait).toBe("chunk")
    expect(await chunks(run, resumed.record)).toEqual([
      ["mined", 0],
      ["submitted", 1],
    ])
  })

  it("asks for an approval for a chunk whose cover the node refused, and keeps the refusal", async () => {
    const run = node()
    run.used.add(word(0x41))
    await run.store.put(
      confirmed({ preauth: preauth([transfer(2n * DAI, 0x41), transfer(DAI, 0x42)]) }),
    )
    const failed = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    expect(await chunks(run, failed.record)).toEqual([
      ["planned", undefined],
      ["planned", 1],
    ])
    expect(failed.record.preauth?.sends[0]?.failure?.code).toBe("backupPasskey.coverSpent")
    // The covered send left goes first, then the refused one's chunk waits on an approval.
    await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    const asking = await landAndStep(run)
    expect(asking.wait).toBe("approval")
    const approved = await resumeRotation(run.deps, asking.record, { prompt: true })
    expect(await chunks(run, approved.record)).toEqual([
      ["mined", 1],
      ["submitted", undefined],
    ])
  })

  it("throws a covered send's own failure to the driver and keeps the cover for the next try", async () => {
    const run = node()
    await run.store.put(confirmed({ preauth: preauth([transfer(3n * DAI, 0x41)]) }))
    const send = run.deps.move.send
    run.deps.move.send = vi.fn(run.failing(new Error("the node is unreachable")))
    await expect(resumeRotation(run.deps, (await run.store.get(OWNER))!)).rejects.toThrow()
    const kept = await run.store.get(OWNER)
    expect(await chunks(run, kept)).toEqual([["planned", 0]])
    expect(kept?.preauth?.sends[0]?.failure).toBeUndefined()
    run.deps.move.send = send
    const retried = await resumeRotation(run.deps, kept!)
    expect(retried.wait).toBe("chunk")
    expect(await chunks(run, retried.record)).toEqual([["submitted", 0]])
  })

  it("cuts a covered chunk again over the live balance once a spend elsewhere leaves it too large", async () => {
    const run = node({ shape: { notes: [2n * DAI], depositTotal: 0n, balance: 2n * DAI } })
    // The run was planned over 3 DAI; another device spent 1 DAI from the one-key account since.
    const planned = { token: "tok", amount: (3n * DAI).toString() }
    await run.store.put(
      confirmed({
        preauth: preauth([transfer(3n * DAI, 0x41)]),
        move: {
          runs: [{ plannedAt: 1, m: 1, depositBound: false, chunks: [{ ...planned, preauth: 0 }] }],
        },
      }),
    )
    const parked = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    expect(parked.record).toMatchObject({ phase: "attention", attention: "move" })
    expect(await chunks(run, parked.record)).toEqual([["planned", undefined]])
    expect(parked.record.preauth?.sends[0]?.failure).toBeUndefined()
    const retried = await retryMove(run.deps, parked.record)
    expect(retried.wait).toBe("chunk")
    expect(
      await Promise.all(retried.record.move!.runs.at(-1)!.chunks.map(run.joined)),
    ).toMatchObject([{ amount: (2n * DAI).toString(), state: "submitted" }])
    expect(await chunks(run, retried.record)).toEqual([["submitted", undefined]])
  })

  it("never rides a cover the node refused again in a later run", async () => {
    const refused = {
      ...transfer(2n * DAI, 0x41),
      failure: { code: "backupPasskey.coverSpent" as const },
    }
    const run = node()
    run.used.add(word(0x41))
    await run.store.put(confirmed({ preauth: preauth([refused, transfer(DAI, 0x42)]) }))
    const fresh = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    expect(fresh.wait).toBe("chunk")
    expect(await chunks(run, fresh.record)).toEqual([
      ["submitted", 1],
      ["planned", undefined],
    ])
  })

  it("moves funds that arrived after paying only on an approval, once the covered sends are out", async () => {
    const run = node({ shape: { notes: [4n * DAI], depositTotal: 0n, balance: 4n * DAI } })
    await run.store.put(
      confirmed({ preauth: preauth([transfer(2n * DAI, 0x41), transfer(DAI, 0x42)]) }),
    )
    await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    const asking = await landAndStep(run).then(() => landAndStep(run))
    expect(asking.wait).toBe("approval")
    expect(asking.record.move?.runs[0]?.chunks.map((c) => c.preauth)).toEqual([0, 1, undefined])
  })

  it("leaves the pay's batch signature off once a block holds the funding, final or not", async () => {
    const run = node()
    run.world.receipts.set(word(30), receipt(TxStatus.CHECKPOINTED))
    await run.payOp(funding(), word(30))
    await run.store.put(
      signedRecord("rerooted", {
        fundings: [funding({ expiresAtMs: 5000 })],
        preauth: preauth([transfer(2n * DAI, 0x41)]),
      }),
    )
    const sent = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    expect(sent.wait).toBe("chunk")
    expect(await chunks(run, sent.record)).toEqual([
      ["submitted", 0],
      ["planned", undefined],
    ])
    expect(sent.record.preauth?.sends[0]?.failure).toBeUndefined()
  })

  it("plans a chunk the node refused again at once, asking for an approval", async () => {
    const run = node()
    await run.store.put(confirmed({ preauth: preauth([transfer(2n * DAI, 0x41)]) }))
    run.deps.move.send = vi.fn(
      run.asSend(async (_t, _a, onTxHash) => {
        await onTxHash(word(0x1ff), { expiresAtMs: 5000 })
        throw rejection()
      }),
    )
    const refused = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    const chunk = await run.joined(refused.record.move!.runs[0]!.chunks[0]!)
    expect(chunk).toMatchObject({ state: "planned" })
    expect(chunk.txHash).toBeUndefined()
    expect(chunk.preauth).toBeUndefined()
    expect((await resumeRotation(run.deps, refused.record)).wait).toBe("approval")
  })

  it.each([
    ["no new proof clears", "Invalid proof", { phase: "attention", attention: "move" }, "planned"],
    ["a new proof clears", "Block header not found", { phase: "rerooted" }, "submitted"],
  ] as const)(
    "plans a covered chunk refused for a reason %s again with its cover, and sends it again only then",
    async (_case, reason, parked, again) => {
      const run = node()
      await run.store.put(confirmed({ preauth: preauth([transfer(3n * DAI, 0x41)]) }))
      const send = run.deps.move.send
      run.deps.move.send = vi.fn(
        run.asSend(async (_t, _a, onTxHash) => {
          await onTxHash(word(0x1ff), { expiresAtMs: 5000 })
          throw new TxRejectedError(word(0x1ff), new Error(`Invalid tx: ${reason}`), [reason])
        }),
      )
      const refused = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
      expect(refused.record).toMatchObject(parked)
      expect(await chunks(run, refused.record)).toEqual([["planned", 0]])
      expect(refused.record.preauth?.sends[0]?.failure).toBeUndefined()
      run.deps.move.send = send
      const next = await resumeRotation(run.deps, refused.record)
      expect(await chunks(run, next.record)).toEqual([[again, 0]])
    },
  )

  it("takes a link the node refused back again at once, asking for an approval", async () => {
    const run = harness({ links: ["link-1"] })
    await run.store.put(
      confirmed({ preauth: preauth([{ link: "link-1", nonce: word(0x40), batch: 0 }]) }),
    )
    run.deps.move.refund = vi.fn(
      run.asRefund(async (_l, onTxHash) => {
        await onTxHash(word(0x1ff), { expiresAtMs: 5000 })
        throw rejection()
      }),
    )
    const refused = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    const link = await run.joined(refused.record.refunds!.links[0]!)
    expect(link).toMatchObject({ state: "planned" })
    expect(link.txHash).toBeUndefined()
    expect((await resumeRotation(run.deps, refused.record)).wait).toBe("approval")
  })

  it("takes a covered link back with no prompt", async () => {
    const run = node({ links: ["link-1"] })
    const covered = preauth([
      { link: "link-1", nonce: word(0x40), batch: 0 },
      transfer(3n * DAI, 0x41),
    ])
    await run.store.put(confirmed({ preauth: covered }))
    const sent = await resumeRotation(run.deps, (await run.store.get(OWNER))!)
    expect(sent.wait).toBe("chunk")
    expect(await Promise.all(sent.record.refunds!.links.map(run.joined))).toMatchObject([
      { state: "submitted", preauth: 0 },
    ])
  })
})
