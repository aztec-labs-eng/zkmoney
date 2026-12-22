import { EthAddress } from "@aztec-labs/foundation/eth-address"

import { BROWSER_MLKEM1024_P384 } from "@obsidion/l1-contracts/resolver_shared_secret.js"

import type { PublicClient } from "viem"
import { describe, expect, it } from "vitest"

import type { ResolverConfig } from "./config.js"
import type { GatewayDeps } from "./gateway.js"
import { importOperatorKey, openAccountSharedSecret } from "./handover.js"
import type { HandoverLookup } from "./resolver_store.js"
import {
  ACCOUNT,
  CHAIN_ID,
  METADATA_REGISTRY,
  OPERATOR,
  type OperatorKey,
  type SealedLog,
  accountSharedSecret,
  operatorKey,
  sealed,
  sealedLogsClient,
} from "./test_helpers.js"

type Logged = { level: "info" | "warn"; message: string; fields: unknown }

function sharedSecretDeps(
  logs: SealedLog[],
  operatorKey: CryptoKey,
  chain: { head?: bigint } = {},
) {
  const client = sealedLogsClient(logs, chain)
  const logged: Logged[] = []
  const deps = {
    config: {
      operatorAddress: EthAddress.fromString(OPERATOR),
    } as ResolverConfig,
    publicClient: client as unknown as PublicClient,
    operatorKey,
    chainId: BigInt(CHAIN_ID),
    log: {
      info: (message: string, fields: unknown) => logged.push({ level: "info", message, fields }),
      warn: (message: string, fields: unknown) => logged.push({ level: "warn", message, fields }),
    } as unknown as GatewayDeps["log"],
  }
  return { deps, client, logged }
}

function registration(sharedSecretCommitment: `0x${string}`) {
  return {
    registry: METADATA_REGISTRY,
    userAddress: ACCOUNT,
    user: {
      l2Address: `0x${"11".repeat(32)}` as const,
      rollupVersion: 5n,
      sharedSecretCommitment,
      resolverOperator: OPERATOR,
    },
  }
}

/** An index of `ACCOUNT` at `cursor`, holding `log` when given. */
function index(cursor?: bigint, log?: SealedLog): HandoverLookup {
  return {
    cursor,
    handover: log && {
      account: ACCOUNT,
      handover: log.handover,
      blockNumber: log.blockNumber ?? 1n,
      logIndex: log.logIndex ?? 0,
    },
  }
}

/** The fields of the log line of a miss that reads `fromBlock` to `toBlock`. */
function miss(reason: string, fromBlock: bigint, toBlock: bigint) {
  return {
    reason,
    registry: METADATA_REGISTRY,
    account: ACCOUNT,
    operator: OPERATOR,
    fromBlock,
    toBlock,
  }
}

describe("importOperatorKey", () => {
  it("imports the key as a native, non-extractable key", async () => {
    const { privateKey } = await operatorKey()
    expect([privateKey instanceof CryptoKey, privateKey.extractable]).toEqual([true, false])
  })

  it("refuses a key that the runtime does not hold natively", async () => {
    await expect(
      importOperatorKey(new Uint8Array(32).fill(1), BROWSER_MLKEM1024_P384),
    ).rejects.toThrow(/no native MLKEM1024-P384/)
  })
})

describe("openAccountSharedSecret", () => {
  it("opens an indexed handover without reading L1", async () => {
    const key = await operatorKey()
    const { sharedSecret, sharedSecretCommitment } = await accountSharedSecret()
    const handover = await sealed(key, sharedSecret, {}, { blockNumber: 3n })
    const { deps, client, logged } = sharedSecretDeps([handover], key.privateKey, { head: 20n })

    const opened = await openAccountSharedSecret(
      deps,
      registration(sharedSecretCommitment),
      index(5n, handover),
    )
    expect(opened.toString()).toBe(sharedSecret.toString())
    expect([client.calls, logged]).toEqual([[], []])
  })

  it("reads only the blocks after the cursor for a handover the index does not hold yet", async () => {
    const key = await operatorKey()
    const { sharedSecret, sharedSecretCommitment } = await accountSharedSecret()
    const { deps, client, logged } = sharedSecretDeps(
      [await sealed(key, sharedSecret, {}, { blockNumber: 8n })],
      key.privateKey,
      { head: 10n },
    )

    const opened = await openAccountSharedSecret(
      deps,
      registration(sharedSecretCommitment),
      index(5n),
    )
    expect(opened.toString()).toBe(sharedSecret.toString())
    expect(client.calls).toEqual(["getBlockNumber", "getContractEvents"])
    expect(client.queries).toEqual([{ fromBlock: 6n, toBlock: 10n }])
    expect(logged).toEqual([
      { level: "info", message: "handover index miss", fields: miss("not_indexed", 6n, 10n) },
    ])
  })

  it.each<[string, (key: OperatorKey) => Promise<SealedLog>]>([
    [
      "seals an earlier shared secret",
      async (key) =>
        sealed(key, (await accountSharedSecret()).sharedSecret, {}, { blockNumber: 3n }),
    ],
    [
      "is sealed to another key",
      async () =>
        sealed(
          await operatorKey(),
          (await accountSharedSecret()).sharedSecret,
          {},
          { blockNumber: 3n },
        ),
    ],
  ])("reads the blocks after the cursor when the indexed handover %s", async (_, indexed) => {
    const key = await operatorKey()
    const { sharedSecret, sharedSecretCommitment } = await accountSharedSecret()
    const stale = await indexed(key)
    const { deps, client, logged } = sharedSecretDeps(
      [stale, await sealed(key, sharedSecret, {}, { blockNumber: 8n })],
      key.privateKey,
      { head: 10n },
    )

    const opened = await openAccountSharedSecret(
      deps,
      registration(sharedSecretCommitment),
      index(5n, stale),
    )
    expect(opened.toString()).toBe(sharedSecret.toString())
    expect(client.queries).toEqual([{ fromBlock: 6n, toBlock: 10n }])
    expect(logged).toEqual([
      { level: "info", message: "handover index miss", fields: miss("indexed_mismatch", 6n, 10n) },
    ])
  })

  it("refuses a name before the indexer's first run, without reading L1", async () => {
    const key = await operatorKey()
    const { sharedSecret, sharedSecretCommitment } = await accountSharedSecret()
    const { deps, client, logged } = sharedSecretDeps(
      [await sealed(key, sharedSecret, {}, { blockNumber: 4n })],
      key.privateKey,
      { head: 10n },
    )

    await expect(
      openAccountSharedSecret(deps, registration(sharedSecretCommitment), index()),
    ).rejects.toThrow(/the handover indexer has not run/)
    expect(client.calls).toEqual([])
    expect(logged).toEqual([
      {
        level: "warn",
        message: "handover index miss: the indexer has not run",
        fields: {
          reason: "no_cursor",
          registry: METADATA_REGISTRY,
          account: ACCOUNT,
          operator: OPERATOR,
        },
      },
    ])
  })

  it.each([
    [10_005n, "info", "handover index miss"],
    [10_006n, "warn", "handover index miss: the index is behind"],
  ])("logs a tail to block %d at %s level", async (head, level, message) => {
    const key = await operatorKey()
    const { sharedSecret, sharedSecretCommitment } = await accountSharedSecret()
    const { deps, logged } = sharedSecretDeps(
      [await sealed(key, sharedSecret, {}, { blockNumber: 8n })],
      key.privateKey,
      { head },
    )

    await openAccountSharedSecret(deps, registration(sharedSecretCommitment), index(5n))
    expect(logged).toEqual([{ level, message, fields: miss("not_indexed", 6n, head) }])
  })

  // Each refusal is read again on the next resolve, so the resolve after the account's handover reaches L1 succeeds.
  it.each<[string, (key: OperatorKey) => Promise<SealedLog[]>, RegExp]>([
    ["no handover", async () => [], /no ResolverSharedSecretSealed/],
    [
      "a handover sealed to another key",
      async () => [await sealed(await operatorKey(), (await accountSharedSecret()).sharedSecret)],
      /the key of resolver operator .* does not open the handover/,
    ],
    [
      "a handover sealed under another chain",
      async (key) => [
        await sealed(key, (await accountSharedSecret()).sharedSecret, { chainId: 1n }),
      ],
      /the key of resolver operator .* does not open the handover/,
    ],
    [
      "a shared secret that does not match the record",
      async (key) => [await sealed(key, (await accountSharedSecret()).sharedSecret)],
      /does not match the shared secret commitment of its record/,
    ],
  ])("refuses %s", async (_, earlier, refusal) => {
    const key = await operatorKey()
    const { sharedSecret, sharedSecretCommitment } = await accountSharedSecret()
    const logs = await earlier(key)
    const { deps } = sharedSecretDeps(logs, key.privateKey)

    await expect(
      openAccountSharedSecret(deps, registration(sharedSecretCommitment), index(0n)),
    ).rejects.toThrow(refusal)
    logs.push(await sealed(key, sharedSecret))
    expect(
      (
        await openAccountSharedSecret(deps, registration(sharedSecretCommitment), index(0n))
      ).toString(),
    ).toBe(sharedSecret.toString())
  })
})
