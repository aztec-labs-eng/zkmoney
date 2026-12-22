import { EthAddress } from "@aztec-labs/foundation/eth-address"

import { BROWSER_MLKEM1024_P384 } from "@obsidion/l1-contracts/resolver_shared_secret.js"

import type { PublicClient } from "viem"
import { describe, expect, it } from "vitest"

import type { ResolverConfig } from "./config.js"
import type { GatewayDeps } from "./gateway.js"
import { type HandoverCache, MemoryHandoverCache } from "./handover_cache.js"
import { importOperatorKeys, openAccountSharedSecret } from "./handover.js"
import {
  ACCOUNT,
  METADATA_REGISTRY,
  OPERATOR,
  type OperatorKey,
  type SealedLog,
  accountSharedSecret,
  operatorKey,
  sealed,
  sealedLogsClient,
} from "./test_helpers.js"

const FROM_BLOCK = 0n

function sharedSecretDeps(
  logs: SealedLog[],
  operatorKeys: CryptoKey[],
  handovers: HandoverCache = new MemoryHandoverCache(),
) {
  const client = sealedLogsClient(logs)
  const warnings: string[] = []
  const deps = {
    config: {
      operatorAddress: EthAddress.fromString(OPERATOR),
      handoverFromBlock: FROM_BLOCK,
    } as ResolverConfig,
    publicClient: client as unknown as PublicClient,
    handovers,
    operatorKeys,
    log: { warn: (message: string) => warnings.push(message) } as unknown as GatewayDeps["log"],
  }
  return { deps, queries: client.queries, warnings }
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

describe("importOperatorKeys", () => {
  it("imports each key as a native, non-extractable key", async () => {
    const keys = await Promise.all([operatorKey(), operatorKey()])
    expect(
      keys.map(({ privateKey }) => [privateKey instanceof CryptoKey, privateKey.extractable]),
    ).toEqual([
      [true, false],
      [true, false],
    ])
  })

  it("refuses a key that the runtime does not hold natively", async () => {
    await expect(
      importOperatorKeys([new Uint8Array(32).fill(1)], BROWSER_MLKEM1024_P384),
    ).rejects.toThrow(/no native MLKEM1024-P384/)
  })
})

describe("openAccountSharedSecret", () => {
  it("opens the account's latest handover and reads it off L1 only once", async () => {
    const key = await operatorKey()
    const older = await accountSharedSecret()
    const { sharedSecret, sharedSecretCommitment } = await accountSharedSecret()
    const { deps, queries } = sharedSecretDeps(
      [await sealed(key, older.sharedSecret), await sealed(key, sharedSecret)],
      [key.privateKey],
    )

    const opened = [
      await openAccountSharedSecret(deps, registration(sharedSecretCommitment)),
      await openAccountSharedSecret(deps, registration(sharedSecretCommitment)),
    ]
    expect(opened.map(String)).toEqual([sharedSecret.toString(), sharedSecret.toString()])
    expect(queries).toEqual([{ fromBlock: FROM_BLOCK, toBlock: 2n }])
  })

  it("opens a handover sealed to a retired key", async () => {
    const [current, retired] = await Promise.all([operatorKey(), operatorKey()])
    const { sharedSecret, sharedSecretCommitment } = await accountSharedSecret()
    const { deps } = sharedSecretDeps(
      [await sealed(retired, sharedSecret)],
      [current.privateKey, retired.privateKey],
    )
    expect(
      (await openAccountSharedSecret(deps, registration(sharedSecretCommitment))).toString(),
    ).toBe(sharedSecret.toString())
  })

  it("reads L1 when the cache fails", async () => {
    const key = await operatorKey()
    const { sharedSecret, sharedSecretCommitment } = await accountSharedSecret()
    const down: HandoverCache = {
      get: () => Promise.reject(new Error("connection refused")),
      set: () => Promise.reject(new Error("connection refused")),
      close: () => {},
    }
    const { deps, warnings } = sharedSecretDeps(
      [await sealed(key, sharedSecret)],
      [key.privateKey],
      down,
    )
    expect(
      (await openAccountSharedSecret(deps, registration(sharedSecretCommitment))).toString(),
    ).toBe(sharedSecret.toString())
    expect(warnings).toEqual([
      "handover cache read failed: connection refused",
      "handover cache write failed: connection refused",
    ])
  })

  // Each refusal leaves the cache as it was, so the resolve after the account's handover reaches L1 succeeds.
  it.each<[string, (key: OperatorKey) => Promise<SealedLog[]>, RegExp]>([
    ["no handover", async () => [], /no ResolverSharedSecretSealed/],
    [
      "a handover sealed to another key",
      async () => [await sealed(await operatorKey(), (await accountSharedSecret()).sharedSecret)],
      /no key of resolver operator .* opens the handover/,
    ],
    [
      "a handover sealed under another chain",
      async (key) => [
        await sealed(key, (await accountSharedSecret()).sharedSecret, { chainId: 1n }),
      ],
      /no key of resolver operator .* opens the handover/,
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
    const { deps } = sharedSecretDeps(logs, [key.privateKey])

    await expect(
      openAccountSharedSecret(deps, registration(sharedSecretCommitment)),
    ).rejects.toThrow(refusal)
    logs.push(await sealed(key, sharedSecret))
    expect(
      (await openAccountSharedSecret(deps, registration(sharedSecretCommitment))).toString(),
    ).toBe(sharedSecret.toString())
  })
})
