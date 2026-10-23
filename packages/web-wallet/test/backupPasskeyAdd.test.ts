// @vitest-environment node
import { BackupRotationStore, fundingStarted, openMasterKey } from "@obsidion/front-core"
import { bytesToBase64Url } from "@obsidion/passkey-web"
import { describe, expect, it, vi } from "vitest"
import {
  approveBackupAdd,
  cancelBackupAdd,
  cancellable,
  checkBackupRoute,
  fundBackupAdd,
  inFlight,
  startBackupAdd,
  watchBackupAdd,
} from "../src/features/backupPasskey/backupPasskeyAdd"
import { DEMO_FUNDING_AMOUNT, DEMO_ROTATION } from "../src/features/backupPasskey/demoRotation"
import {
  MASTER_KEY,
  OWNER,
  ROOT_PUBKEY,
  createdRecord,
  makeBackupAddDeps,
  phaseLine,
  sent,
  signedRecord,
} from "./support/backupAdd"
import { MemoryStorage } from "./support/fakePasskeyCeremony"

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

describe("starting a backup add", () => {
  it("creates the backup, seals the master key under its PRF and saves the attempt", async () => {
    const { deps, store, ceremony, seen, outcomes } = makeBackupAddDeps()
    const record = await startBackupAdd(deps)
    expect(record.phase).toBe("created")
    expect(record.owner).toBe(OWNER)
    expect(ceremony.creates).toHaveLength(1)
    expect(ceremony.asserts).toHaveLength(0)
    expect(ceremony.creates[0].userName).toBe("brave-otter-42")
    const cred = ceremony.creds.get(record.backup.credentialId)!
    expect(record.backup.pubkeyHex).toHaveLength(128)
    expect(cred).toBeDefined()
    const opened = await openMasterKey({
      envelope: Buffer.from(record.backup.envelopeHex!, "hex"),
      prf: { first: seen.prf! },
      account: OWNER,
      credentialId: record.backup.credentialId,
    })
    expect(hex(opened)).toBe(hex(MASTER_KEY))
    expect(record.backup.userHandle).toBe(bytesToBase64Url(cred.handle))
    expect((await store.get(OWNER))?.attemptId).toBe("attempt-1")
    expect(outcomes).toEqual(["succeeded"])
  })

  it("refuses a second attempt while one is saved, and leaves the saved one as it is", async () => {
    const { deps, store } = makeBackupAddDeps()
    const first = await startBackupAdd(deps)
    deps.attemptId = () => "attempt-2"
    await expect(startBackupAdd(deps)).rejects.toThrow("already pending")
    const kept = await store.get(OWNER)
    expect(kept?.attemptId).toBe("attempt-1")
    expect(kept?.backup.credentialId).toBe(first.backup.credentialId)
  })

  it("an add ended during the creation saves nothing", async () => {
    const abort = new AbortController()
    const { deps, store } = makeBackupAddDeps({
      driver: async (ceremony, options) => {
        const created = await ceremony.create({
          rpId: options.rpId,
          rpName: options.rpName,
          userName: options.userName,
          prfFirstSalt: new Uint8Array(32).fill(1),
        })
        abort.abort()
        return {
          created,
          slot: "first",
          prfOutput: created.prfFirst!,
          securityKey: false,
          facts: { provider: "unknown" },
        }
      },
    })
    await expect(startBackupAdd(deps, abort.signal)).rejects.toThrow()
    expect(await store.get(OWNER)).toBeNull()
  })

  it("an add ended while the store was being read saves nothing", async () => {
    const abort = new AbortController()
    class AbortingRead extends MemoryStorage {
      override async getItem(key: string) {
        abort.abort()
        return super.getItem(key)
      }
    }
    const { deps, store } = makeBackupAddDeps({ storage: new AbortingRead() })
    await expect(startBackupAdd(deps, abort.signal)).rejects.toThrow()
    expect(await store.get(OWNER)).toBeNull()
  })

  it("an add ended while its record was being written drops that record", async () => {
    const abort = new AbortController()
    class HoldingWrite extends MemoryStorage {
      held = false
      release: () => void = () => {}
      override async setItem(key: string, value: string) {
        if (!this.held) {
          this.held = true
          await new Promise<void>((resolve) => (this.release = resolve))
        }
        return super.setItem(key, value)
      }
    }
    const storage = new HoldingWrite()
    const { deps, store } = makeBackupAddDeps({ storage })
    const adding = startBackupAdd(deps, abort.signal)
    while (!storage.held) await new Promise((resolve) => setTimeout(resolve, 0))
    abort.abort()
    storage.release()
    await expect(adding).rejects.toThrow()
    expect(await store.get(OWNER)).toBeNull()
    expect(await new BackupRotationStore(storage).get(OWNER)).toBeNull()
  })

  it("zeroes the PRF output and its master key copy once the key is sealed", async () => {
    let handed: Uint8Array | undefined
    const { deps } = makeBackupAddDeps({
      driver: async (ceremony, options) => {
        const created = await ceremony.create({
          rpId: options.rpId,
          rpName: options.rpName,
          userName: options.userName,
          prfFirstSalt: new Uint8Array(32).fill(1),
        })
        handed = created.prfFirst!
        return {
          created,
          slot: "first",
          prfOutput: created.prfFirst!,
          securityKey: false,
          facts: { provider: "unknown" },
        }
      },
    })
    const copies: Uint8Array[] = []
    const read = deps.masterKey
    deps.masterKey = () => {
      const copy = read()
      copies.push(copy)
      return copy
    }
    await startBackupAdd(deps)
    expect(handed!.every((b) => b === 0)).toBe(true)
    expect(copies).toHaveLength(1)
    expect(copies[0].every((b) => b === 0)).toBe(true)
    expect(MASTER_KEY.every((b) => b === 7)).toBe(true)
  })

  it("zeroes the PRF output when sealing fails", async () => {
    let handed: Uint8Array | undefined
    const { deps, store } = makeBackupAddDeps({
      driver: async (ceremony, options) => {
        const created = await ceremony.create({
          rpId: options.rpId,
          rpName: options.rpName,
          userName: options.userName,
          prfFirstSalt: new Uint8Array(32).fill(1),
        })
        handed = created.prfFirst!
        return {
          created,
          slot: "first",
          prfOutput: created.prfFirst!,
          securityKey: false,
          facts: { provider: "unknown" },
        }
      },
      seal: async () => {
        throw new Error("seal broke")
      },
    })
    await expect(startBackupAdd(deps)).rejects.toThrow("seal broke")
    await expect(startBackupAdd(deps)).rejects.toMatchObject({ name: "LeftoverPasskeyError" })
    expect(handed!.every((b) => b === 0)).toBe(true)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("zeroes the PRF output when the master key cannot be read", async () => {
    let handed: Uint8Array | undefined
    const { deps, store } = makeBackupAddDeps({
      driver: async (ceremony, options) => {
        const created = await ceremony.create({
          rpId: options.rpId,
          rpName: options.rpName,
          userName: options.userName,
          prfFirstSalt: new Uint8Array(32).fill(1),
        })
        handed = created.prfFirst!
        return {
          created,
          slot: "first",
          prfOutput: created.prfFirst!,
          securityKey: false,
          facts: { provider: "unknown" },
        }
      },
    })
    deps.masterKey = () => {
      throw new Error("locked")
    }
    await expect(startBackupAdd(deps)).rejects.toThrow("locked")
    expect(handed!.every((b) => b === 0)).toBe(true)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("a refused creation saves nothing and the attempt reports the failure", async () => {
    const { deps, store, outcomes } = makeBackupAddDeps({
      driver: async () => {
        throw new Error("provider refused")
      },
    })
    await expect(startBackupAdd(deps)).rejects.toThrow("provider refused")
    expect(await store.get(OWNER)).toBeNull()
    expect(outcomes).toEqual(["failed"])
  })

  it("a PRF of the wrong length ends on the codec's error with nothing saved", async () => {
    const { deps, store, outcomes } = makeBackupAddDeps({
      driver: async (ceremony, options) => {
        const created = await ceremony.create({
          rpId: options.rpId,
          rpName: options.rpName,
          userName: options.userName,
          prfFirstSalt: new Uint8Array(32).fill(1),
        })
        return {
          created,
          slot: "first",
          prfOutput: new Uint8Array(16),
          securityKey: false,
          facts: { provider: "unknown" },
        }
      },
    })
    await expect(startBackupAdd(deps)).rejects.toThrow(/prfOutput/)
    expect(await store.get(OWNER)).toBeNull()
    expect(outcomes).toEqual(["failed"])
  })

  it("a write storage refuses ends the attempt", async () => {
    class Refusing extends MemoryStorage {
      override async setItem(): Promise<void> {
        throw new Error("quota")
      }
    }
    const { deps, store, outcomes } = makeBackupAddDeps({ storage: new Refusing() })
    await expect(startBackupAdd(deps)).rejects.toThrow("quota")
    expect(await store.get(OWNER)).toBeNull()
    expect(outcomes).toEqual(["failed"])
  })
})

describe("the rotation's steps", () => {
  it("approving prepares the plan over both keys and saves it as signed", async () => {
    const { deps, store } = makeBackupAddDeps()
    const created = await startBackupAdd(deps)
    const signed = await approveBackupAdd(deps, created)
    expect(signed.phase).toBe("signed")
    expect(signed.rotation).toEqual(DEMO_ROTATION)
    expect(signed.plan).toMatchObject({
      address: `0x2${"ab".repeat(31)}`,
      fundingAmount: DEMO_FUNDING_AMOUNT.toString(),
      approvals: 1,
      moves: 2,
    })
    expect(BigInt(signed.plan!.credited) < DEMO_FUNDING_AMOUNT).toBe(true)
    expect((await store.get(OWNER))?.phase).toBe("signed")
    expect(deps.rootPubkeyHex).toBe(ROOT_PUBKEY)
  })

  it("a route that is not paying parks the attempt, and paying again returns it", async () => {
    let paying = false
    const { deps, store } = makeBackupAddDeps({ quote: async () => (paying ? "ok" : "route") })
    const signed = await approveBackupAdd(deps, await startBackupAdd(deps))
    const parked = await checkBackupRoute(deps, signed)
    expect(parked.phase).toBe("attention")
    expect(parked.attention).toBe("route")
    expect(cancellable(parked)).toBe(true)
    expect(await checkBackupRoute(deps, parked)).toBe(parked)
    paying = true
    const back = await checkBackupRoute(deps, parked)
    expect(back.phase).toBe("signed")
    expect(back.attention).toBeUndefined()
    expect((await store.get(OWNER))?.phase).toBe("signed")
  })

  it("funding publishes the attempt, and the watch follows it to done without the envelope", async () => {
    const { deps, store } = makeBackupAddDeps()
    const signed = await approveBackupAdd(deps, await startBackupAdd(deps))
    const published = await fundBackupAdd(deps, signed)
    expect(published.phase).toBe("published")
    expect(published.fundings[0]?.sentAt).toBeGreaterThan(0)
    expect(cancellable(published)).toBe(false)
    expect(inFlight(published)).toBe(true)
    const seen: string[] = []
    const stop = store.onChanged(([r]) => {
      if (r) seen.push(phaseLine(r))
    })
    const done = await watchBackupAdd(deps, published)
    stop()
    expect(seen).toEqual(["funded", "swept", "rerooted", "moved 1/2", "moved 2/2", "done 2/2"])
    expect(done.phase).toBe("done")
    expect(done.backup.envelopeHex).toBeUndefined()
    expect((await store.get(OWNER))?.backup.envelopeHex).toBeUndefined()
    expect(inFlight(done)).toBe(false)
  })

  it("stamps the record before the send, so a failed send still blocks cancel", async () => {
    const { deps, store } = makeBackupAddDeps({
      fund: async () => {
        throw new Error("rpc down")
      },
    })
    const signed = await approveBackupAdd(deps, await startBackupAdd(deps))
    await expect(fundBackupAdd(deps, signed)).rejects.toThrow("rpc down")
    const stamped = (await store.get(OWNER))!
    expect(stamped.phase).toBe("signed")
    expect(stamped.fundings[0]?.sentAt).toBeGreaterThan(0)
    expect(cancellable(stamped)).toBe(false)
    expect(inFlight(stamped)).toBe(true)
    expect(await checkBackupRoute(deps, stamped)).toBe(stamped)
    await expect(fundBackupAdd(deps, stamped)).rejects.toThrow("already sent")
  })

  it("a send that settles after the watch moved on leaves the later phase", async () => {
    let finish: () => void = () => {}
    const { deps, store } = makeBackupAddDeps({
      fund: () => new Promise<void>((resolve) => (finish = resolve)),
    })
    const signed = await approveBackupAdd(deps, await startBackupAdd(deps))
    const funding = fundBackupAdd(deps, signed)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const stamped = (await store.get(OWNER))!
    expect(fundingStarted(stamped)).toBe(true)
    expect((await watchBackupAdd(deps, stamped)).phase).toBe("done")
    finish()
    expect((await funding).phase).toBe("done")
    expect((await store.get(OWNER))?.phase).toBe("done")
  })

  it("a quote that answers after the funding was stamped changes nothing", async () => {
    let answer: (quote: "ok" | "route") => void = () => {}
    const { deps, store } = makeBackupAddDeps({
      quote: () => new Promise((resolve) => (answer = resolve)),
    })
    const signed = await approveBackupAdd(deps, await startBackupAdd(deps))
    const checking = checkBackupRoute(deps, signed)
    expect((await fundBackupAdd(deps, signed)).phase).toBe("published")
    answer("route")
    expect((await checking).phase).toBe("published")
    const stored = await store.get(OWNER)
    expect(stored?.phase).toBe("published")
    expect(stored?.attention).toBeUndefined()
  })

  it("a step that finishes after the attempt was cancelled writes nothing back", async () => {
    let answer: (quote: "ok" | "route") => void = () => {}
    const { deps, store } = makeBackupAddDeps({
      quote: () => new Promise((resolve) => (answer = resolve)),
    })
    const signed = await approveBackupAdd(deps, await startBackupAdd(deps))
    const checking = checkBackupRoute(deps, signed)
    await cancelBackupAdd(deps, signed)
    answer("route")
    await expect(checking).rejects.toThrow("attempt is gone")
    expect(await store.get(OWNER)).toBeNull()
  })

  it("an ended watch stops where the record is", async () => {
    const { deps, store } = makeBackupAddDeps()
    const published = await fundBackupAdd(
      deps,
      await approveBackupAdd(deps, await startBackupAdd(deps)),
    )
    const abort = new AbortController()
    abort.abort()
    await expect(watchBackupAdd(deps, published, abort.signal)).rejects.toThrow()
    expect((await store.get(OWNER))?.phase).toBe("published")
  })
})

describe("resuming over a saved record", () => {
  it("quotes a reloaded approval from the record, with dependencies that never prepared it", async () => {
    const quote = vi.fn(async () => "ok" as const)
    const { deps } = makeBackupAddDeps({ quote })
    const record = signedRecord()
    await deps.store.put(record)
    expect((await checkBackupRoute(deps, record)).phase).toBe("signed")
    expect(quote).toHaveBeenCalledWith({ plan: record.plan, rotation: record.rotation })
  })

  it("done drops the envelope and the approval, and a fresh store reads it back", async () => {
    const { deps, storage } = makeBackupAddDeps()
    const signed = await approveBackupAdd(deps, await startBackupAdd(deps))
    const done = await watchBackupAdd(deps, await fundBackupAdd(deps, signed))
    expect(done.phase).toBe("done")
    expect(done.rotation?.signature).toBeUndefined()
    expect(done.backup.envelopeHex).toBeUndefined()
    expect(await new BackupRotationStore(storage).get(OWNER)).toEqual(done)
  })
})

describe("cancelling", () => {
  it("drops the record before anything is funded and refuses afterwards", async () => {
    const { deps, store, storage } = makeBackupAddDeps()
    const created = await startBackupAdd(deps)
    expect(cancellable(created)).toBe(true)
    await cancelBackupAdd(deps, created)
    expect(await store.get(OWNER)).toBeNull()

    const funded = signedRecord({ phase: "published", ...sent() })
    await store.put(funded)
    expect(cancellable(funded)).toBe(false)
    await expect(cancelBackupAdd(deps, funded)).rejects.toThrow("cannot be cancelled")
    expect((await store.get(OWNER))?.phase).toBe("published")
    expect((await new BackupRotationStore(storage).get(OWNER))?.phase).toBe("published")
    expect(cancellable(createdRecord({ phase: "funded" }))).toBe(false)
  })

  it("a cancel over a stale snapshot refuses while the funding stamp is still being written", async () => {
    class HoldingStorage extends MemoryStorage {
      hold = false
      release: () => void = () => {}
      override async setItem(key: string, value: string) {
        if (this.hold) await new Promise<void>((resolve) => (this.release = resolve))
        return super.setItem(key, value)
      }
    }
    const storage = new HoldingStorage()
    const { deps, store } = makeBackupAddDeps({ storage })
    const signed = await approveBackupAdd(deps, await startBackupAdd(deps))
    storage.hold = true
    const funding = fundBackupAdd(deps, signed)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await expect(cancelBackupAdd(deps, signed)).rejects.toThrow("funding already sent")
    storage.hold = false
    storage.release()
    expect((await funding).phase).toBe("published")
    expect((await store.get(OWNER))?.phase).toBe("published")
  })

  it("a cancel over a record another attempt replaced leaves the new one", async () => {
    const { deps, store } = makeBackupAddDeps()
    const first = await startBackupAdd(deps)
    await cancelBackupAdd(deps, first)
    deps.attemptId = () => "attempt-2"
    await startBackupAdd(deps)
    await expect(cancelBackupAdd(deps, first)).rejects.toThrow("moved on")
    expect((await store.get(OWNER))?.attemptId).toBe("attempt-2")
  })

  it("a damaged or conflicting record can be started over only while nothing was funded", () => {
    const corrupt = createdRecord({ phase: "attention", attention: "corrupt", suspended: "signed" })
    expect(cancellable(corrupt)).toBe(true)
    expect(cancellable({ ...corrupt, ...sent() })).toBe(false)
    expect(cancellable(createdRecord({ phase: "conflict" }))).toBe(true)
    expect(cancellable(createdRecord({ phase: "conflict", ...sent() }))).toBe(false)
    expect(
      cancellable(
        createdRecord({ phase: "attention", attention: "stranded", suspended: "signed" }),
      ),
    ).toBe(false)
    expect(
      cancellable(createdRecord({ phase: "attention", attention: "move", suspended: "signed" })),
    ).toBe(false)
  })
})
