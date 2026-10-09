import { readFile } from "node:fs/promises"
import { setImmediate } from "node:timers/promises"
import { Router } from "express"
import { BarretenbergSync } from "@aztec/bb.js"
import { respondHttpError } from "../httpError.js"

const PAST_USER = 1n
const field = (value: bigint) => Buffer.from(value.toString(16).padStart(64, "0"), "hex")

/**
 * The file a browser proves past use against: Poseidon2(category, address) for every listed
 * address, sorted, 32 bytes each. It names no address.
 */
export async function pastUserLeaves(list: string): Promise<Buffer> {
  const api = await BarretenbergSync.initSingleton()
  const addresses = [...new Set(list.split("\n").map((l) => l.trim().toLowerCase()))]
  const leaves: Buffer[] = []
  for (const address of addresses.filter(Boolean)) {
    const inputs = [field(PAST_USER), field(BigInt(address))]
    leaves.push(Buffer.from(api.poseidon2Hash({ inputs }).hash))
    if (leaves.length % 10_000 === 0) await setImmediate()
  }
  return Buffer.concat(leaves.sort(Buffer.compare))
}

/** GET /domain/eligibility/leaves — open; built from the address list on the first request. */
export function createEligibilityLeavesRouter(listPath: URL): Router {
  let leaves: Promise<Buffer> | undefined
  return Router().get("/eligibility/leaves", async (_req, res) => {
    try {
      leaves ??= readFile(listPath, "utf-8").then(pastUserLeaves)
      res.set("Cache-Control", "public, max-age=3600")
      res.type("application/octet-stream").send(await leaves)
    } catch (err) {
      leaves = undefined
      respondHttpError(res, err, "domain/eligibility/leaves")
    }
  })
}
