/**
 * What the extension will and will not start proving by itself, and the words it says while it does.
 *
 * A proof is minutes of every core and a mailbox holds hundreds of messages, so the two rules worth
 * holding under test are the gate — an aligned signature and a total the classifier stands behind —
 * and the cap, which has to survive a scan checking it from four fetches at once.
 */

import { readFileSync } from "node:fs"
import { beforeEach, describe, expect, it } from "vitest"

import { parseKeyRecord, verifyMessage, type DkimVerification } from "@obsidion/mail-core"

import { queueReadInvoice } from "../src/background/proveQueue"
import { STAGES } from "../src/prove/offscreen/protocol"
import { readJobs, type ProofJob } from "../src/prove/queue/store"
import { proofLine } from "../src/prove/queue/watch"
import { printedMessage } from "./e2e/message.ts"

const RECORDS = (
  JSON.parse(readFileSync(new URL("fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

const CORPUS = (selector: string, domain: string) => {
  const text = RECORDS[`${selector}._domainkey.${domain}`]
  if (text === undefined) return Promise.resolve({ status: "no-record" as const, reason: selector })
  const parsed = parseKeyRecord(text)
  return Promise.resolve(
    "record" in parsed
      ? { status: "found" as const, records: [parsed.record], dnssecValidated: false }
      : { status: "malformed" as const, reason: parsed.reason },
  )
}

/** Enough of the extensions API for the queue, which is storage plus the two calls that wake a
 *  proving document. */
function installFakeChrome(): void {
  const held = new Map<string, unknown>()
  const read = (keys: string | string[] | null) => {
    const names = keys === null ? [...held.keys()] : Array.isArray(keys) ? keys : [keys]
    return Object.fromEntries(
      names.filter((name) => held.has(name)).map((name) => [name, held.get(name)]),
    )
  }
  // The keeper probes for a prover on wake-up; a unit test has no network to find one on.
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch")
  }
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys: string | string[] | null) => read(keys),
        set: async (items: Record<string, unknown>) => {
          for (const [name, value] of Object.entries(items)) held.set(name, value)
        },
        remove: async (keys: string | string[]) => {
          for (const name of Array.isArray(keys) ? keys : [keys]) held.delete(name)
        },
        getKeys: async () => [...held.keys()],
      },
      onChanged: { addListener: () => undefined, removeListener: () => undefined },
    },
    alarms: { create: async () => undefined, clear: async () => undefined },
    offscreen: { hasDocument: async () => true, createDocument: async () => undefined },
    runtime: { sendMessage: async () => undefined },
  } as unknown as typeof chrome
}

const verified = async (): Promise<DkimVerification> => {
  const message = printedMessage()
  return verifyMessage(message.raw, { lookupKey: message.lookupKey!, allowExpired: true })
}

const unaligned = async (): Promise<DkimVerification> => {
  const raw = new Uint8Array(
    readFileSync(new URL("fixtures/corpus/esp-unaligned.eml", import.meta.url)),
  )
  return verifyMessage(raw, { lookupKey: CORPUS, allowExpired: true })
}

describe("proofs the extension starts by itself", () => {
  beforeEach(installFakeChrome)

  it("queues an aligned invoice that carries a total", async () => {
    const job = await queueReadInvoice("one", await verified(), true, "")
    expect(job?.status).toBe("queued")
    expect(job?.bodyHash).not.toBeNull()
    expect((await readJobs()).map((held) => held.id)).toEqual(["one"])
  })

  it("leaves a message with no total alone", async () => {
    expect(await queueReadInvoice("one", await verified(), false, "")).toBeNull()
    expect(await readJobs()).toHaveLength(0)
  })

  it("leaves a signature that is not the supplier's own alone", async () => {
    const verification = await unaligned()
    expect(verification.outcome).toBe("verified-but-unaligned")
    expect(await queueReadInvoice("one", verification, true, "")).toBeNull()
    expect(await readJobs()).toHaveLength(0)
  })

  it("reads the same message twice without queueing it twice", async () => {
    const verification = await verified()
    await queueReadInvoice("one", verification, true, "")
    expect(await queueReadInvoice("one", verification, true, "")).toBeNull()
    expect(await readJobs()).toHaveLength(1)
  })

  // The scan fetches four messages at once, so the cap is only real if it holds against four reads
  // that all check it before any of them has taken a place.
  it("holds three outstanding jobs against a whole batch arriving at once", async () => {
    const verification = await verified()
    const queued = await Promise.all(
      ["a", "b", "c", "d", "e"].map((id) => queueReadInvoice(id, verification, true, "")),
    )
    expect(queued.filter(Boolean)).toHaveLength(3)
    expect(await readJobs()).toHaveLength(3)
  })

  it("takes another once one of them is out of the way", async () => {
    const verification = await verified()
    for (const id of ["a", "b", "c", "d"]) await queueReadInvoice(id, verification, true, "")
    expect(await readJobs()).toHaveLength(3)

    const [first] = await readJobs()
    await chrome.storage.local.set({ [`prove.job.${first.id}`]: { ...first, status: "done" } })
    expect(await queueReadInvoice("d", verification, true, "")).not.toBeNull()
    expect(await readJobs()).toHaveLength(4)
  })
})

describe("what a proof's progress says", () => {
  const job = (patch: Partial<ProofJob>): ProofJob => ({
    id: "one",
    status: "running",
    bytes: 4096,
    bodyHash: null,
    done: 0,
    total: 0,
    note: STAGES.proving,
    attempts: 1,
    enqueuedAt: 0,
    startedAt: 60_000,
    finishedAt: null,
    beatAt: 0,
    error: null,
    resultBytes: 0,
    ...patch,
  })

  it("names the chunk being worked on, not the ones behind it", () => {
    expect(proofLine(job({ done: 2, total: 9 }), 102_000)).toBe("Proving 3 of 9, 42s")
  })

  // The plan is known before the backend is, so a count here would claim work that has not begun.
  it("says the prover is starting, with no count, while it loads", () => {
    expect(proofLine(job({ note: STAGES.starting, total: 9 }), 63_000)).toBe(
      "Starting the prover, 3s",
    )
  })

  it("says the last leaf is landing rather than counting past the total", () => {
    expect(proofLine(job({ note: STAGES.closing, done: 9, total: 9 }), 180_000)).toBe(
      "Closing the proof, 2m",
    )
  })

  it("reports a finished proof as finished", () => {
    const done = job({ status: "done", finishedAt: 300_000, resultBytes: 86_000 })
    expect(proofLine(done)).toBe("Proved in 4m, entirely in this browser")
  })

  it("reports a failure with its reason", () => {
    expect(proofLine(job({ status: "failed", error: "the seam would not join" }))).toBe(
      "Proving stopped: the seam would not join",
    )
  })

  it("says a proof was dropped rather than showing a time for one that is gone", () => {
    const dropped = job({ status: "done", finishedAt: 300_000, resultBytes: 0 })
    expect(proofLine(dropped)).toBe("Proved, and the proof was dropped to save space")
  })
})
