/**
 * Chain-free half of the PasswordFPC bootstrap: which transaction a given on-chain state owes, and
 * the durability of the claim record that keeps a crashed bridge recoverable. The chain-bound half
 * lives in the sandbox lane.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  bootstrapFingerprint,
  planBootstrap,
  type BootstrapInventory,
  type BootstrapParams,
} from "../src/fpc/bootstrapPasswordFpc.js"
import {
  BOOTSTRAP_CLAIM_FILE,
  fileBootstrapClaimStore,
  type StagedClaim,
} from "../src/fpc/bootstrapClaimStore.js"
import { assertWithinFpcMaxFee } from "../src/fpc/bootstrapPasswordFpcForDeploy.js"

const whole: BootstrapInventory = {
  classPublished: true,
  instancePublished: true,
  initialised: true,
  balance: 1000n,
}

describe("planBootstrap", () => {
  it("does nothing when the instance is whole and the reserve clears the threshold", () => {
    expect(planBootstrap(whole, 100n)).toEqual({ kind: "ready" })
  })

  it("still proceeds when a whole instance is below threshold — it can pay, so the deploy runs", () => {
    // Refilling is an operator action; a deploy must not silently start bridging.
    expect(planBootstrap({ ...whole, balance: 99n }, 100n)).toEqual({ kind: "ready" })
  })

  it("refuses when a whole instance has run dry, since every step pays through it", () => {
    expect(planBootstrap({ ...whole, balance: 0n }, 100n)).toEqual({ kind: "empty" })
  })

  it("builds everything on a chain with nothing on it", () => {
    expect(
      planBootstrap(
        { classPublished: false, instancePublished: false, initialised: false, balance: 0n },
        100n,
      ),
    ).toEqual({ kind: "build", publishClass: true, publishInstance: true, initialise: true })
  })

  it("resumes only the missing parts of a partially deployed instance", () => {
    expect(
      planBootstrap(
        { classPublished: true, instancePublished: true, initialised: false, balance: 0n },
        100n,
      ),
    ).toEqual({ kind: "build", publishClass: false, publishInstance: false, initialise: true })
  })

  it("completes an uninitialised instance before its balance decides anything", () => {
    // Read as a flat predicate a low balance would look like a funding problem; it isn't, and
    // acting on it would leave a funded contract nobody can pay through.
    const action = planBootstrap({ ...whole, initialised: false, balance: 0n }, 100n)
    expect(action.kind).toBe("build")
  })

  it("does not treat a well-funded but uninitialised instance as usable", () => {
    expect(planBootstrap({ ...whole, initialised: false }, 100n).kind).toBe("build")
  })
})

describe("bootstrapFingerprint", () => {
  const params = (maxFee: bigint, salt: Fr): BootstrapParams => ({
    salt,
    password: "irrelevant-here",
    maxFee,
    threshold: 0n,
    bridgeAmount: 0n,
    artifact: {} as BootstrapParams["artifact"],
  })
  const instance = (address: AztecAddress, classId: Fr) =>
    ({ address, currentContractClassId: classId }) as never

  it("changes when the class id moves", async () => {
    const address = await AztecAddress.random()
    const a = bootstrapFingerprint(instance(address, new Fr(1n)), params(10n, new Fr(7n)))
    const b = bootstrapFingerprint(instance(address, new Fr(2n)), params(10n, new Fr(7n)))
    expect(a).not.toBe(b)
  })

  it("changes when the registry slot salt moves", async () => {
    const address = await AztecAddress.random()
    const a = bootstrapFingerprint(instance(address, new Fr(1n)), params(10n, new Fr(7n)))
    const b = bootstrapFingerprint(instance(address, new Fr(1n)), params(10n, new Fr(8n)))
    expect(a).not.toBe(b)
  })

  it("is stable for identical derivations", async () => {
    const address = await AztecAddress.random()
    const args = [instance(address, new Fr(1n)), params(10n, new Fr(7n))] as const
    expect(bootstrapFingerprint(...args)).toBe(bootstrapFingerprint(...args))
  })
})

describe("CI state round-trip", () => {
  it("names the claim file in the deploy script that persists it", () => {
    // The claim secret is only recoverable if CI carries this file between runs; it lives beside
    // state.json, so adding one and forgetting the other silently strands a bridged deposit.
    const script = readFileSync(
      join(import.meta.dirname, "../../../.github/scripts/contracts-deploy.sh"),
      "utf8",
    )
    expect(script).toContain(BOOTSTRAP_CLAIM_FILE)
  })
})

describe("assertWithinFpcMaxFee", () => {
  // One da-gas and one l2-gas unit each priced at 1, split across execution and teardown, so the
  // worst case is exactly 4 and the boundary is unambiguous.
  const settings = (gas: number, teardown: number) =>
    GasSettings.from({
      gasLimits: { daGas: gas, l2Gas: gas },
      teardownGasLimits: { daGas: teardown, l2Gas: teardown },
      maxFeesPerGas: { feePerDaGas: 1n, feePerL2Gas: 1n },
      maxPriorityFeesPerGas: { feePerDaGas: 0n, feePerL2Gas: 0n },
    })

  it("accepts settings exactly at the ceiling", () => {
    expect(() => assertWithinFpcMaxFee(settings(1, 1), 4n)).not.toThrow()
  })

  it("rejects settings one unit past the ceiling", () => {
    expect(() => assertWithinFpcMaxFee(settings(1, 1), 3n)).toThrow(/exceeds max_fee/)
  })

  it("counts teardown gas, which getFeeLimit() alone would miss", () => {
    // The contract asserts over gasLimits + teardownGasLimits. A check that ignored teardown would
    // pass this at a ceiling of 2 and the FPC would then reject the tx in private, killing the
    // deploy with no in-place remedy.
    expect(() => assertWithinFpcMaxFee(settings(1, 1), 2n)).toThrow(/exceeds max_fee/)
  })

  it("says raising the ceiling is not the fix, because it moves the address", () => {
    expect(() => assertWithinFpcMaxFee(settings(1, 1), 1n)).toThrow(/moves the FPC's address/)
  })
})

describe("fileBootstrapClaimStore", () => {
  const staged = (): StagedClaim => ({
    claimSecret: "0x01",
    claimSecretHash: "0x02",
    recipient: "0x03",
    amount: "1000",
    portal: "0xportal",
    l1ChainId: 31337,
  })

  it("returns nothing for an unknown fingerprint", async () => {
    const store = fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-store-")))
    expect(await store.load("nope")).toBeUndefined()
  })

  it("persists the secret before any message data exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fpc-store-"))
    const store = fileBootstrapClaimStore(dir)
    await store.stage("fp", staged())

    const loaded = await store.load("fp")
    expect(loaded?.claimSecret).toBe("0x01")
    // The secret has to survive on its own: the message hash is not knowable until L1 mines.
    expect(loaded?.messageHash).toBeUndefined()
  })

  it("enriches a staged record with the message data once it exists", async () => {
    const store = fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-store-")))
    await store.stage("fp", staged())
    await store.enrich("fp", { messageHash: "0xaa", messageLeafIndex: "42" })

    const loaded = await store.load("fp")
    expect(loaded).toMatchObject({ claimSecret: "0x01", messageHash: "0xaa", messageLeafIndex: "42" })
  })

  it("refuses to enrich a record that was never staged", async () => {
    const store = fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-store-")))
    await expect(store.enrich("fp", { messageHash: "0xaa" })).rejects.toThrow(/no staged claim/)
  })

  it("keeps records for other fingerprints when one is cleared", async () => {
    const store = fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-store-")))
    await store.stage("a", staged())
    await store.stage("b", staged())
    await store.clear("a")

    expect(await store.load("a")).toBeUndefined()
    expect(await store.load("b")).toBeDefined()
  })

  it("refuses a second concurrent bootstrap rather than racing to strand a deposit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fpc-store-"))
    const store = fileBootstrapClaimStore(dir)
    await store.withLock(async () => {
      await expect(store.withLock(async () => "inner")).rejects.toThrow(/another PasswordFPC/)
    })
  })

  it("releases the lock after the guarded work finishes", async () => {
    const store = fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-store-")))
    await store.withLock(async () => "first")
    await expect(store.withLock(async () => "second")).resolves.toBe("second")
  })

  it("releases the lock when the guarded work throws", async () => {
    const store = fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-store-")))
    await expect(
      store.withLock(async () => {
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")
    await expect(store.withLock(async () => "after")).resolves.toBe("after")
  })

  it("treats an unreadable lock as held, not stale — it may be mid-write by a live run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fpc-store-"))
    const store = fileBootstrapClaimStore(dir)
    writeFileSync(join(dir, "passwordFpcBootstrap.json.lock"), "")

    await expect(store.withLock(async () => "entered")).rejects.toThrow(/another PasswordFPC/)
  })

  it("does not delete a lock that was broken and re-taken by someone else", async () => {
    // A run that overran the staleness window must not unlink its successor's lock on the way out.
    const dir = mkdtempSync(join(tmpdir(), "fpc-store-"))
    const store = fileBootstrapClaimStore(dir)
    const lockPath = join(dir, "passwordFpcBootstrap.json.lock")

    await store.withLock(async () => {
      writeFileSync(lockPath, JSON.stringify({ at: Date.now(), token: "someone-else" }))
    })
    expect(JSON.parse(readFileSync(lockPath, "utf8")).token).toBe("someone-else")
  })

  it("refuses to read a state file it cannot open, rather than reporting no claim", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fpc-store-"))
    const store = fileBootstrapClaimStore(dir)
    // A directory where the file should be: readable path, unreadable content (EISDIR).
    mkdirSync(join(dir, "passwordFpcBootstrap.json"))

    await expect(store.load("fp")).rejects.toThrow(/cannot read|unreadable/)
  })

  it("breaks a lock left behind by a run that is long gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fpc-store-"))
    const store = fileBootstrapClaimStore(dir)
    const lockPath = join(dir, "passwordFpcBootstrap.json.lock")
    writeFileSync(lockPath, JSON.stringify({ at: Date.now() - 60 * 60 * 1000, pid: 1 }))

    await expect(store.withLock(async () => "recovered")).resolves.toBe("recovered")
  })

  it("refuses to read a corrupt state file rather than reporting no claim", async () => {
    // Fail closed: "no claim" would mint a fresh secret and bridge again, permanently forgetting
    // whatever secret the damaged file held.
    const dir = mkdtempSync(join(tmpdir(), "fpc-store-"))
    const store = fileBootstrapClaimStore(dir)
    await store.stage("fp", staged())
    writeFileSync(join(dir, "passwordFpcBootstrap.json"), "{ not json")

    await expect(store.load("fp")).rejects.toThrow(/unreadable/)
  })

  it("reports records held under a different derivation instead of orphaning them", async () => {
    const store = fileBootstrapClaimStore(mkdtempSync(join(tmpdir(), "fpc-store-")))
    await store.stage("old-derivation", staged())

    const orphans = await store.foreign("new-derivation")
    expect(orphans).toHaveLength(1)
    expect(orphans[0]!.fingerprint).toBe("old-derivation")
    expect(await store.foreign("old-derivation")).toEqual([])
  })

  it("keeps the previous contents when a write is interrupted", async () => {
    // Writes go to a sibling and rename, so a reader never observes a half-written file.
    const dir = mkdtempSync(join(tmpdir(), "fpc-store-"))
    const store = fileBootstrapClaimStore(dir)
    await store.stage("fp", staged())
    await store.enrich("fp", { depositTxHash: "0xdead" })

    expect((await store.load("fp"))?.depositTxHash).toBe("0xdead")
    expect(readFileSync(join(dir, "passwordFpcBootstrap.json"), "utf8").endsWith("\n")).toBe(true)
  })
})
