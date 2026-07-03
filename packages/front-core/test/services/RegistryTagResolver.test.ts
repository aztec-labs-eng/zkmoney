/**
 * Forward tag resolution against the Registry — unit tests over a stub viem
 * client (the sdk primitive's contract read is exercised through it, so this
 * pins the full normalize → compose → read → shape path plus the rollup guard
 * and the throw-vs-null contract).
 */

import { describe, expect, it } from "vitest"
import type { Address, Hex, PublicClient } from "viem"
import {
  RegistryTagResolver,
  TagValidationError,
} from "../../src/core/services/RegistryTagResolver"
import { composeWireNameHash } from "../../src/core/services/wireDomain"

const REGISTRY = "0x86e84e3f8cd4a562087982f10046c3356a96b5bf" as Address
const ENS_DOMAIN = "oxidedev.eth"
const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const ZERO = "0x0000000000000000000000000000000000000000"
const L2_ADDRESS = `0x${"11".repeat(32)}` as Hex
const STEALTH = { x: 0x1234n, y: 0x5678n }

// `cast namehash "alice.oxidedev.eth"` — the byte-exact wire node.
const ALICE_NAME_HASH = "0xb7d6f0b63c4bf46885e85b261ff4f8d4c2461b29c6159fd239426d839b9e1d3c"

function userRecord(overrides: { rollupVersion?: bigint } = {}) {
  return {
    nameHash: ALICE_NAME_HASH,
    l2Address: L2_ADDRESS,
    rollupVersion: overrides.rollupVersion ?? 4n,
    stealthPublicKey: STEALTH,
    resolver: "0x00000000000000000000000000000000000000cc",
  }
}

function stubClient(opts: { account: string; user?: unknown; throws?: boolean }) {
  const calls: { functionName: string; args: unknown[] }[] = []
  const client = {
    readContract: async (params: { functionName: string; args: unknown[] }) => {
      calls.push({ functionName: params.functionName, args: params.args })
      if (opts.throws) throw new Error("RPC down")
      if (params.functionName === "userByNameHash") return opts.account
      if (params.functionName === "getUser") return opts.user
      throw new Error(`unexpected read: ${params.functionName}`)
    },
  } as unknown as PublicClient
  return { client, calls }
}

function resolver(client: PublicClient) {
  return new RegistryTagResolver({ client, registry: REGISTRY, ensDomain: ENS_DOMAIN })
}

describe("RegistryTagResolver.resolveTag", () => {
  it("maps a registered on-rollup record to a resolved result", async () => {
    const { client } = stubClient({ account: ACCOUNT, user: userRecord() })

    const result = await resolver(client).resolveTag("alice", 4n)

    expect(result).toEqual({
      status: "resolved",
      l2Address: L2_ADDRESS,
      rollupId: "4",
      sipaStealthPublicKey: STEALTH,
      xmtpAddress: null,
    })
  })

  it("returns notFound for an unregistered name", async () => {
    const { client } = stubClient({ account: ZERO })
    expect(await resolver(client).resolveTag("ghost", 4n)).toEqual({ status: "notFound" })
  })

  it("returns staleRollup when the record is scoped to a different rollup", async () => {
    const { client } = stubClient({ account: ACCOUNT, user: userRecord({ rollupVersion: 3n }) })
    expect(await resolver(client).resolveTag("alice", 4n)).toEqual({ status: "staleRollup" })
  })

  it("propagates a transport failure as a throw (deferred-retry contract)", async () => {
    const { client } = stubClient({ account: ACCOUNT, throws: true })
    await expect(resolver(client).resolveTag("alice", 4n)).rejects.toThrow(/RPC down/)
  })

  it("normalizes display chrome to the same wire nameHash as the bare tag", async () => {
    const bare = stubClient({ account: ZERO })
    await resolver(bare.client).resolveTag("alice", 4n)
    const display = stubClient({ account: ZERO })
    await resolver(display.client).resolveTag("@Alice.zk.money", 4n)

    expect(bare.calls[0].args[0]).toBe(ALICE_NAME_HASH)
    expect(display.calls[0].args[0]).toBe(ALICE_NAME_HASH)
    expect(bare.calls[0].args[0]).toBe(composeWireNameHash("alice", ENS_DOMAIN))
  })

  it("rejects invalid / non-ASCII input before hashing or reading the Registry", async () => {
    const { client, calls } = stubClient({ account: ZERO })

    await expect(resolver(client).resolveTag("ab", 4n)).rejects.toBeInstanceOf(TagValidationError)
    await expect(resolver(client).resolveTag("bad tag!", 4n)).rejects.toBeInstanceOf(
      TagValidationError,
    )
    await expect(resolver(client).resolveTag("café", 4n)).rejects.toBeInstanceOf(TagValidationError)
    expect(calls).toHaveLength(0)
  })
})
