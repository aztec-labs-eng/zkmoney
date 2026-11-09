/**
 * Chain-free half of the PasswordFPC bootstrap: which transaction a given on-chain state owes, and
 * the durability of the claim record that keeps a crashed bridge recoverable. The chain-bound half
 * lives in the sandbox lane.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { GasSettings } from "@aztec-labs/stdlib/gas"
import { planBootstrap, type BootstrapInventory } from "../src/fpc/bootstrapPasswordFpc.js"
import {
  BOOTSTRAP_CLAIM_FILE,
  fileBootstrapClaimStore,
  type ChainIdentity,
  type ClaimRecord,
  type Marker,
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

describe("CI state round-trip", () => {
  it("names the claim file in the deploy script that persists it", () => {
    // The claim secret is only recoverable if CI carries this file between runs; it lives beside
    // state.json, so adding one and forgetting the other silently strands a bridged deposit.
    const script = readFileSync(
      join(import.meta.dirname, "../../deployctl/bash/contracts/run_contract_deployer.sh"),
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
  const CHAIN: ChainIdentity = {
    l1ChainId: "31337",
    l1GenesisHash: `0x${"11".repeat(32)}`,
    rollupAddress: `0x${"22".repeat(20)}`,
    portal: `0x${"33".repeat(20)}`,
  }
  const ADDR = `0x${"44".repeat(32)}`
  const OTHER = `0x${"55".repeat(32)}`
  const marker: Marker = { chain: CHAIN, startedAt: "2026-08-28T00:00:00.000Z" }
  const claim: ClaimRecord = {
    chain: CHAIN,
    claimAmount: "1000",
    claimSecret: `0x${"66".repeat(32)}`,
    messageLeafIndex: "7",
    messageHash: `0x${"77".repeat(32)}`,
  }

  const freshDir = () => mkdtempSync(join(tmpdir(), "fpc-store-"))
  const filePath = (dir: string) => join(dir, BOOTSTRAP_CLAIM_FILE)
  const writeRaw = (dir: string, body: string) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(filePath(dir), body)
  }

  it("returns nothing for an address it holds no record for", async () => {
    expect(await fileBootstrapClaimStore(freshDir()).load(ADDR)).toBeUndefined()
  })

  it("creates the state directory on the first write", async () => {
    const dir = join(freshDir(), "nested", "deeper")
    const store = fileBootstrapClaimStore(dir)
    await store.stage(ADDR, marker)
    expect(await store.load(ADDR)).toEqual(marker)
  })

  it("replaces a marker with the claim record once the deposit mines", async () => {
    const store = fileBootstrapClaimStore(freshDir())
    await store.stage(ADDR, marker)
    await store.stage(ADDR, claim)
    expect(await store.load(ADDR)).toEqual(claim)
  })

  it("persists every field as a JSON string", async () => {
    const dir = freshDir()
    await fileBootstrapClaimStore(dir).stage(ADDR, claim)
    const onDisk = JSON.parse(readFileSync(filePath(dir), "utf8")).claims[ADDR]
    for (const value of [
      ...Object.values(onDisk.chain),
      onDisk.claimAmount,
      onDisk.claimSecret,
      onDisk.messageLeafIndex,
      onDisk.messageHash,
    ]) {
      expect(typeof value).toBe("string")
    }
  })

  it("lists records held under other addresses", async () => {
    const store = fileBootstrapClaimStore(freshDir())
    await store.stage(ADDR, claim)
    await store.stage(OTHER, marker)
    const all = await store.all()
    expect(all.map((e) => e.address).sort()).toEqual([ADDR, OTHER].sort())
  })

  it("keeps records for other addresses when one is cleared", async () => {
    const store = fileBootstrapClaimStore(freshDir())
    await store.stage(ADDR, claim)
    await store.stage(OTHER, claim)
    await store.clear(ADDR)
    expect(await store.load(ADDR)).toBeUndefined()
    expect(await store.load(OTHER)).toEqual(claim)
  })

  it("refuses a file it cannot open, rather than reporting no record", async () => {
    const dir = freshDir()
    mkdirSync(filePath(dir))
    await expect(fileBootstrapClaimStore(dir).load(ADDR)).rejects.toThrow(
      /refusing to treat it as empty/,
    )
  })

  it("refuses a corrupt file rather than reporting no record", async () => {
    const dir = freshDir()
    writeRaw(dir, "{ not json")
    await expect(fileBootstrapClaimStore(dir).load(ADDR)).rejects.toThrow(/unreadable/)
  })

  it("names the migration when the file was written by an earlier build", async () => {
    const dir = freshDir()
    writeRaw(dir, JSON.stringify({ claims: { "0xabc:0xdef": { claimSecretHash: "0x1" } } }))
    await expect(fileBootstrapClaimStore(dir).load(ADDR)).rejects.toThrow(/earlier build/)
  })

  it.each([
    ["a top-level array", "[]"],
    ["an unexpected top-level key", JSON.stringify({ claims: {}, extra: 1 })],
    ["claims as an array", JSON.stringify({ claims: [] })],
    ["claims as null", JSON.stringify({ claims: null })],
    ["an empty record", JSON.stringify({ claims: { [ADDR]: {} } })],
    [
      "a non-address key",
      JSON.stringify({ claims: { "0x01": { chain: CHAIN, startedAt: marker.startedAt } } }),
    ],
    [
      "a record missing a field",
      JSON.stringify({
        claims: {
          [ADDR]: {
            chain: CHAIN,
            claimAmount: "1",
            claimSecret: claim.claimSecret,
            messageLeafIndex: "1",
          },
        },
      }),
    ],
    [
      "a record mixing both variants",
      JSON.stringify({ claims: { [ADDR]: { ...claim, startedAt: marker.startedAt } } }),
    ],
    [
      "a record with an extra field",
      JSON.stringify({ claims: { [ADDR]: { ...claim, note: "x" } } }),
    ],
    ["a non-string field", JSON.stringify({ claims: { [ADDR]: { ...claim, claimAmount: 1000 } } })],
    [
      "a non-decimal amount",
      JSON.stringify({ claims: { [ADDR]: { ...claim, claimAmount: "0x10" } } }),
    ],
    ["a zero amount", JSON.stringify({ claims: { [ADDR]: { ...claim, claimAmount: "0" } } })],
    [
      "a malformed portal address",
      JSON.stringify({ claims: { [ADDR]: { ...claim, chain: { ...CHAIN, portal: "0x00" } } } }),
    ],
    [
      "an unparseable timestamp",
      JSON.stringify({ claims: { [ADDR]: { chain: CHAIN, startedAt: "never" } } }),
    ],
  ])("refuses %s rather than reporting no record", async (_label, body) => {
    const dir = freshDir()
    writeRaw(dir, body)
    await expect(fileBootstrapClaimStore(dir).load(ADDR)).rejects.toThrow(
      /does not match the bootstrap record shape/,
    )
  })

  it("keeps the previous contents when a write is interrupted", async () => {
    const dir = freshDir()
    const store = fileBootstrapClaimStore(dir)
    await store.stage(ADDR, claim)
    writeFileSync(`${filePath(dir)}.${process.pid}.tmp`, "{ torn")
    expect(await store.load(ADDR)).toEqual(claim)
  })
})
