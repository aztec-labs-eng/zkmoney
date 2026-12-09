import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import express from "express"
import { describe, expect, it } from "vitest"
import { BarretenbergSync } from "@aztec-foundation/bb.js"
import { createEligibilityLeavesRouter, pastUserLookup } from "../../src/eligibility/leaves.js"
import { withServer } from "../harness/withServer.js"

const A = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"
const B = "0x2b5ad5c4795c026514f8317c7a215e218dccd6cf"

describe("GET /domain/eligibility/leaves", () => {
  it("serves the sorted past-user leaf hashes and no address", async () => {
    const dir = mkdtempSync(join(tmpdir(), "leaves-"))
    writeFileSync(join(dir, "list.txt"), `${B}\n${A.toUpperCase()}\n${A}\n`)
    const app = express().use(
      "/domain",
      createEligibilityLeavesRouter(pathToFileURL(join(dir, "list.txt"))),
    )
    const api = await BarretenbergSync.initSingleton()
    const field = (v: bigint) => Buffer.from(v.toString(16).padStart(64, "0"), "hex")
    const leaf = (address: string) =>
      Buffer.from(api.poseidon2Hash({ inputs: [field(1n), field(BigInt(address))] }).hash)

    await withServer(app, async (base) => {
      const res = await fetch(`${base}/domain/eligibility/leaves`)
      expect(res.status).toBe(200)
      const body = Buffer.from(await res.arrayBuffer())
      expect(body).toEqual(Buffer.concat([leaf(A), leaf(B)].sort(Buffer.compare)))
      expect(body.includes(Buffer.from(A.slice(2), "hex"))).toBe(false)
    })
  })
})

describe("pastUserLookup", () => {
  it("finds a checksummed address on a lowercase list, and reads the list again after a failed read", async () => {
    let reads = 0
    const listed = pastUserLookup(async () => {
      reads++
      if (reads === 1) throw new Error("unreadable")
      return `${A}\n${B}\n`
    })
    await expect(listed(A)).rejects.toThrow("unreadable")
    await expect(listed("0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf")).resolves.toBe(true)
    await expect(listed("0x0000000000000000000000000000000000000001")).resolves.toBe(false)
    expect(reads).toBe(2)
  })
})
