import { readFile } from "node:fs/promises"
import { setImmediate } from "node:timers/promises"
import { Router } from "express"
import { BarretenbergSync } from "@aztec-foundation/bb.js"
import { respondHttpError } from "../httpError.js"

const PAST_USER = 1n
const field = (value: bigint) => Buffer.from(value.toString(16).padStart(64, "0"), "hex")

/**
 * The file a browser proves past use against: Poseidon2(category, address) for every listed
 * address, sorted, 32 bytes each. It names no address.
 */
export async function pastUserLeaves(list: string): Promise<Buffer> {
  const api = await BarretenbergSync.initSingleton()
  const leaves: Buffer[] = []
  for (const address of pastUserAddresses(list)) {
    const inputs = [field(PAST_USER), field(BigInt(address))]
    leaves.push(Buffer.from(api.poseidon2Hash({ inputs }).hash))
    if (leaves.length % 10_000 === 0) await setImmediate()
  }
  return Buffer.concat(leaves.sort(Buffer.compare))
}

const TREE_DEPTH = 19

/** The root a proof against these sorted leaves commits to: the circuit's depth, zero-padded. */
export async function pastUserRoot(leaves: Buffer): Promise<`0x${string}`> {
  const api = await BarretenbergSync.initSingleton()
  const hash2 = (l: Buffer, r: Buffer) => Buffer.from(api.poseidon2Hash({ inputs: [l, r] }).hash)
  let layer: Buffer[] = []
  for (let i = 0; i < leaves.length; i += 32) layer.push(leaves.subarray(i, i + 32))
  let zero = field(0n)
  for (let level = 0; level < TREE_DEPTH; level++) {
    const next: Buffer[] = []
    for (let i = 0; i < layer.length; i += 2) next.push(hash2(layer[i]!, layer[i + 1] ?? zero))
    layer = next
    zero = hash2(zero, zero)
    if (level % 4 === 0) await setImmediate()
  }
  return `0x${(layer[0] ?? zero).toString("hex")}`
}

/** The list's addresses, lowercased, each once. */
export function pastUserAddresses(list: string): Set<string> {
  return new Set(
    list
      .split("\n")
      .map((l) => l.trim().toLowerCase())
      .filter(Boolean),
  )
}

/**
 * Whether an address is on the list that `read` returns, case ignored. The list is read on the
 * first call, and again after a failed read.
 */
export function pastUserLookup(read: () => Promise<string>): (address: string) => Promise<boolean> {
  let listed: Promise<Set<string>> | undefined
  return async (address) => {
    listed ??= read().then(pastUserAddresses)
    try {
      return (await listed).has(address.toLowerCase())
    } catch (err) {
      listed = undefined
      throw err
    }
  }
}

/** The listed addresses plus `extra`, for a dev stack that tests with its own wallet. */
export async function pastUserList(listPath: URL, extra: readonly string[] = []): Promise<string> {
  return [await readFile(listPath, "utf-8"), ...extra].join("\n")
}

/** GET /domain/eligibility/leaves — open; built from the address list on the first request. */
export function createEligibilityLeavesRouter(
  listPath: URL,
  extra: readonly string[] = [],
): Router {
  let leaves: Promise<Buffer> | undefined
  return Router().get("/eligibility/leaves", async (_req, res) => {
    try {
      leaves ??= pastUserList(listPath, extra).then(pastUserLeaves)
      res.set("Cache-Control", "public, max-age=3600")
      res.type("application/octet-stream").send(await leaves)
    } catch (err) {
      leaves = undefined
      respondHttpError(res, err, "domain/eligibility/leaves")
    }
  })
}
