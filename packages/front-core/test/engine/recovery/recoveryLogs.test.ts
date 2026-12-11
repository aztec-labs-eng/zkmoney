// @vitest-environment node
/**
 * The recovery logs a sign-in reads: one entry per tag over the page's node, opened under the key
 * the caller derives. A node that does not answer leaves the entry failed, never an empty read.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { computeSiloedPrivateLogFirstField } from "@aztec-labs/stdlib/hash"
import type { LogResult, PrivateLogsQuery } from "@aztec-labs/stdlib/logs"
import { createPace } from "@obsidion/core/cadence"
import {
  accountRecordEntries,
  bundledNoticeboard,
  credentialListEntries,
  classOnlyAddresses,
  DEFAULT_CONTRACTS,
  RecoveryEntryKind,
  recoveryKey,
  type AccountRecord,
  type ContractService,
  type ObsidionWallet,
  type RecoveryEntry,
} from "@obsidion/sdk"
import type { Hex } from "viem"
import { describe, expect, it } from "vitest"
import { recoverySecret } from "../../../src/engine/recovery/accountRecovery"
import {
  credentialsListedUnder,
  recordUnder,
  recoveryLogs,
} from "../../../src/engine/recovery/recoveryLogs"
import { credentialIdToMetadata } from "../../../src/oxide/oxideWebAuthn"
import { queries } from "../../../src/engine/runtime/query"
import { fixed } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"

const MSK = new Fr(77n)
const NODE_DOWN = new Error("node down")

const record: AccountRecord = {
  sequence: 1n,
  rollupVersion: 1n,
  factory: "0x00000000000000000000000000000000000000fa",
  tag: "alice",
  fee: 0n,
  keys: [],
}

/** A node holding `entries`, whose first `failures` log reads fail. */
async function nodeWith(entries: RecoveryEntry[], failures: number) {
  const [address] = await classOnlyAddresses(bundledNoticeboard, DEFAULT_CONTRACTS.noticeboard)
  const byTag = new Map<string, LogResult[]>()
  for (const [i, entry] of entries.entries()) {
    const siloed = (await computeSiloedPrivateLogFirstField(address!, entry.tag)).toString()
    byTag.set(siloed, [
      ...(byTag.get(siloed) ?? []),
      {
        logData: [new Fr(0n), ...entry.payload],
        blockNumber: i + 1,
        txIndexWithinBlock: 0,
        logIndexWithinTx: 0,
      } as unknown as LogResult,
    ])
  }
  let left = failures
  return {
    getPrivateLogsByTags: async (query: PrivateLogsQuery) => {
      if (left-- > 0) throw NODE_DOWN
      return query.tags.map((tagQuery) => {
        const { tag, afterLog } =
          "tag" in tagQuery ? tagQuery : { tag: tagQuery, afterLog: undefined }
        return afterLog ? [] : byTag.get(tag.value.toString()) ?? []
      })
    },
  }
}

const logsOver = (node: Awaited<ReturnType<typeof nodeWith>>) =>
  recoveryLogs(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    fixed("wallet", { node } as unknown as ObsidionWallet),
    fixed("contractService", bundledNoticeboard as unknown as ContractService),
  )

describe("recoveryLogs", () => {
  it("a failed read reports failed, and the next read finds the record", async () => {
    const node = await nodeWith(await accountRecordEntries(recoverySecret(MSK), record), 1)
    const logs = logsOver(node)
    await expect(recordUnder(logs, MSK)).rejects.toBe(NODE_DOWN)
    const key = await recoveryKey(RecoveryEntryKind.AccountRecord, recoverySecret(MSK))
    expect(logs(key.kind, key.tag).get().status).toBe("failed")
    expect(await recordUnder(logs, MSK)).toEqual(record)
  })

  it("reads the credential ids a tag's list names, as their raw ids", async () => {
    const nameHash: Hex = `0x${"ab".repeat(32)}`
    const credentialId = "AQIDBA"
    const node = await nodeWith(
      await credentialListEntries(nameHash, [credentialIdToMetadata(credentialId)]),
      0,
    )
    expect(await credentialsListedUnder(logsOver(node), nameHash)).toEqual([credentialId])
  })

  it("reads back a credential id of WebAuthn's longest length, beside a short one", async () => {
    const nameHash: Hex = `0x${"cd".repeat(32)}`
    const longest = Buffer.alloc(1023, 0xd7).toString("base64url")
    const short = Buffer.alloc(16, 0x11).toString("base64url")
    const node = await nodeWith(
      await credentialListEntries(nameHash, [
        credentialIdToMetadata(longest),
        credentialIdToMetadata(short),
      ]),
      0,
    )
    expect(new Set(await credentialsListedUnder(logsOver(node), nameHash))).toEqual(
      new Set([longest, short]),
    )
  })

  it("reads nothing under a key that sealed no record", async () => {
    const node = await nodeWith(await accountRecordEntries(recoverySecret(MSK), record), 0)
    expect(await recordUnder(logsOver(node), new Fr(78n))).toBeUndefined()
  })
})
