/**
 * Witness recovery from the Registry's `NameClaimed` log — unit tests against a stub client. What
 * is ours (and load-bearing) is the selection: the event also fires on name CHANGES, so an account
 * can carry several logs and handing a superseded one to `subscribe_with_name_claim` would present
 * a signature over a name the account no longer owns.
 */

import { describe, expect, it } from "vitest"
import type { Address, Hex, PublicClient } from "viem"
import { readNameClaimLog } from "../../src/services/nameClaimLog.js"

const REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f" as Address
const ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const OLD_NAME = `0x${"11".repeat(32)}` as Hex
const LIVE_NAME = `0x${"22".repeat(32)}` as Hex
const ZERO_NAME = `0x${"00".repeat(32)}` as Hex

const log = (nameHash: Hex, nonce: bigint, signature: Hex) => ({
  args: { userAddress: ACCOUNT, nameHash, nonce, deadline: 1893456000n, signature },
})

function stubClient(opts: { nameHash: Hex; logs: ReturnType<typeof log>[] }): {
  client: PublicClient
  logArgs: unknown[]
} {
  const logArgs: unknown[] = []
  const client = {
    readContract: async () => ({ nameHash: opts.nameHash }),
    getLogs: async (params: { args?: unknown }) => {
      logArgs.push(params.args)
      return opts.logs
    },
  } as unknown as PublicClient
  return { client, logArgs }
}

describe("readNameClaimLog", () => {
  it("returns the claim artifacts for a registered account", async () => {
    const { client, logArgs } = stubClient({
      nameHash: LIVE_NAME,
      logs: [log(LIVE_NAME, 7n, "0xabcd")],
    })
    const record = await readNameClaimLog(client, REGISTRY, ACCOUNT)

    expect(record).toEqual({
      nameHash: LIVE_NAME,
      nonce: "7",
      deadline: "1893456000",
      signature: "0xabcd",
    })
    // Scoped to both indexed topics — the account alone would also match superseded names.
    expect(logArgs[0]).toEqual({ userAddress: ACCOUNT, nameHash: LIVE_NAME })
  })

  it("takes the newest log, so a name change supersedes the claim that preceded it", async () => {
    const { client } = stubClient({
      nameHash: LIVE_NAME,
      logs: [log(LIVE_NAME, 1n, "0x1111"), log(LIVE_NAME, 2n, "0x2222")],
    })
    expect((await readNameClaimLog(client, REGISTRY, ACCOUNT))?.nonce).toBe("2")
  })

  it("is null for an account that never claimed — no witness, no subscription", async () => {
    const { client } = stubClient({ nameHash: ZERO_NAME, logs: [log(OLD_NAME, 1n, "0x1111")] })
    expect(await readNameClaimLog(client, REGISTRY, ACCOUNT)).toBeNull()
  })

  it("is null when the registry record exists but no matching log does", async () => {
    const { client } = stubClient({ nameHash: LIVE_NAME, logs: [] })
    expect(await readNameClaimLog(client, REGISTRY, ACCOUNT)).toBeNull()
  })
})
