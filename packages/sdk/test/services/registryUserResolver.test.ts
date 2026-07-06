/**
 * Registry User-record read — unit tests against a stub client (the call
 * shape + zero-address short-circuit + the throw-not-null transport contract
 * are ours; the RPC itself is viem's). The live acceptance is env-gated:
 * LIVE_OXIDE=1 + LIVE_OXIDE_NAME cross-checks a registered name on the
 * deployed registry against a direct getUser read.
 */

import { describe, expect, it } from "vitest"
import { createPublicClient, http, type Address, type Hex, type PublicClient } from "viem"
import { namehash } from "viem/ens"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { getUser, readUserAddress } from "@oxide/l1-contracts"
import { readUserByNameHash } from "../../src/services/registryUserResolver.js"

const REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f" as Address
const NAME_HASH = "0x362ff52ec1322af82c3743567f194601ce6513a0f846f8851a1334e3bdd706cd" as Hex
const ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const ZERO = "0x0000000000000000000000000000000000000000"

const USER = {
  nameHash: NAME_HASH,
  l2Address: `0x${"11".repeat(32)}` as Hex,
  rollupVersion: 4n,
  stealthPublicKey: { x: 0x1234n, y: 0x5678n },
  resolver: "0x00000000000000000000000000000000000000cc" as Address,
}

function stubClient(handlers: { userByNameHash: () => unknown; getUser?: () => unknown }) {
  const calls: { functionName: string; args: unknown[] }[] = []
  const client = {
    readContract: async (params: { functionName: string; args: unknown[] }) => {
      calls.push({ functionName: params.functionName, args: params.args })
      if (params.functionName === "userByNameHash") return handlers.userByNameHash()
      if (params.functionName === "getUser") {
        if (!handlers.getUser) throw new Error("getUser must not be called")
        return handlers.getUser()
      }
      throw new Error(`unexpected read: ${params.functionName}`)
    },
  } as unknown as PublicClient
  return { client, calls }
}

describe("readUserByNameHash", () => {
  it("composes userByNameHash → getUser into a User record for a registered name", async () => {
    const { client, calls } = stubClient({ userByNameHash: () => ACCOUNT, getUser: () => USER })

    const record = await readUserByNameHash(client, REGISTRY, NAME_HASH)

    expect(record).not.toBeNull()
    expect(record!.account).toBe(ACCOUNT)
    expect(record!.l2Address).toBe(USER.l2Address)
    expect(record!.rollupVersion).toBe(4n)
    expect(record!.sipaStealthPublicKey).toEqual({ x: 0x1234n, y: 0x5678n })
    expect(record!.resolver).toBe(USER.resolver)
    // nameHash → account first, then the account struct.
    expect(calls.map((c) => c.functionName)).toEqual(["userByNameHash", "getUser"])
    expect(calls[0].args[0]).toBe(NAME_HASH)
    expect(calls[1].args[0]).toBe(ACCOUNT)
  })

  it("returns null for an unregistered name without reading the User struct", async () => {
    const { client, calls } = stubClient({ userByNameHash: () => ZERO })

    const record = await readUserByNameHash(client, REGISTRY, NAME_HASH)

    expect(record).toBeNull()
    expect(calls.map((c) => c.functionName)).toEqual(["userByNameHash"])
  })

  it("propagates a transport failure as a throw, never a null", async () => {
    const client = {
      readContract: async () => {
        throw new Error("RPC down")
      },
    } as unknown as PublicClient

    await expect(readUserByNameHash(client, REGISTRY, NAME_HASH)).rejects.toThrow(/RPC down/)
  })
})

describe.runIf(process.env.LIVE_OXIDE === "1")("live registry user record", () => {
  it.runIf(Boolean(process.env.LIVE_OXIDE_NAME))(
    "reads a registered name's record byte-equal to a direct getUser",
    async () => {
      const manifest = await (await fetch("https://d1162cdsa8f9md.cloudfront.net/dev.json")).json()
      const { tuple } = extractOxideEnvTuple(manifest, "v4")
      if (!tuple.registry) throw new Error("live dev.json lacks the registry")
      const client = createPublicClient({
        transport: http(
          process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
        ),
      }) as PublicClient

      const nameHash = namehash(process.env.LIVE_OXIDE_NAME as string)
      const record = await readUserByNameHash(client, tuple.registry as Address, nameHash)
      expect(record).not.toBeNull()

      const account = await readUserAddress(client, tuple.registry as Address, nameHash)
      const direct = await getUser(client, tuple.registry as Address, account)
      expect(record!.l2Address).toBe(direct.l2Address)
      expect(record!.rollupVersion).toBe(direct.rollupVersion)
    },
    120_000,
  )
})
