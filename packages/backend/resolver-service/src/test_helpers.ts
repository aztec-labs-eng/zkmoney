import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"

import {
  type ResolverSharedSecretContext,
  deriveSharedSecretCommitment,
  generateOperatorKeyPair,
  sealResolverSharedSecret,
} from "@obsidion/l1-contracts/resolver_shared_secret.js"

import type { Address, Hex, PublicClient } from "viem"

import { importOperatorKey } from "./handover.js"
import type { HandoverIndexDeps } from "./handover_index.js"
import type { ResolverStore } from "./resolver_store.js"

export const CHAIN_ID = 31337
export const METADATA_REGISTRY: Address = "0x00000000000000000000000000000000000000e2"
export const ACCOUNT: Address = "0x00000000000000000000000000000000000000e3"
export const OPERATOR: Address = "0x00000000000000000000000000000000000000e4"
export const NAME_REGISTRY: Address = "0x00000000000000000000000000000000000000e1"

/** A context of `ACCOUNT` and `OPERATOR` on the test chain. */
export const CONTEXT: ResolverSharedSecretContext = {
  chainId: BigInt(CHAIN_ID),
  registry: METADATA_REGISTRY,
  account: ACCOUNT,
  operator: OPERATOR,
}

export type OperatorKey = { privateKey: CryptoKey; publicKey: Uint8Array }

/** A fresh operator key pair, with its private key imported as the gateway imports it. */
export async function operatorKey(): Promise<OperatorKey> {
  const pair = await generateOperatorKeyPair()
  return { privateKey: await importOperatorKey(pair.privateKey), publicKey: pair.publicKey }
}

/** A shared secret of `ACCOUNT` and its commitment, as the account's record holds it. */
export async function accountSharedSecret(): Promise<{
  sharedSecret: Fr
  sharedSecretCommitment: Hex
}> {
  const sharedSecret = Fr.random()
  return {
    sharedSecret,
    sharedSecretCommitment: (await deriveSharedSecretCommitment(sharedSecret, ACCOUNT)).toString(),
  }
}

export type SealedLog = {
  user: Address
  resolverOperator: Address
  handover: Hex
  blockNumber?: bigint
  logIndex?: number
}

/** A `ResolverSharedSecretSealed` of a shared secret sealed to `key` under `context`, emitted for `ACCOUNT` and `OPERATOR`. */
export async function sealed(
  key: OperatorKey,
  sharedSecret: Fr,
  context: Partial<ResolverSharedSecretContext> = {},
  place: Pick<SealedLog, "blockNumber" | "logIndex"> = {},
): Promise<SealedLog> {
  return {
    user: ACCOUNT,
    resolverOperator: OPERATOR,
    handover: await sealResolverSharedSecret(key.publicKey, sharedSecret, {
      ...CONTEXT,
      ...context,
    }),
    ...place,
  }
}

const sameAddress = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase()

/**
 * The L1 reads that find `ResolverSharedSecretSealed`: `getContractEvents` answers its query from `logs`, by its
 * topics and its range. A log with no block number is in the block of its position, from 1. The head is
 * `chain.head`, read on each call, or else the block of the last log. `calls` names every read, in order.
 */
export function sealedLogsClient(logs: SealedLog[], chain: { head?: bigint } = {}) {
  const queries: { fromBlock: bigint; toBlock: bigint }[] = []
  const calls: string[] = []
  return {
    queries,
    calls,
    getChainId: () => {
      calls.push("getChainId")
      return Promise.resolve(CHAIN_ID)
    },
    getBlockNumber: () => {
      calls.push("getBlockNumber")
      return Promise.resolve(chain.head ?? BigInt(logs.length))
    },
    getContractEvents: (query: {
      eventName: string
      args: { user?: Address; resolverOperator: Address }
      fromBlock: bigint
      toBlock: bigint
    }) => {
      calls.push("getContractEvents")
      if (query.eventName !== "ResolverSharedSecretSealed") {
        throw new Error(`unexpected event ${query.eventName}`)
      }
      queries.push({ fromBlock: query.fromBlock, toBlock: query.toBlock })
      const matching = logs.flatMap(({ blockNumber, logIndex, ...args }, index) => {
        const block = blockNumber ?? BigInt(index + 1)
        return (query.args.user === undefined || sameAddress(args.user, query.args.user)) &&
          sameAddress(args.resolverOperator, query.args.resolverOperator) &&
          block >= query.fromBlock &&
          block <= query.toBlock
          ? [{ args, blockNumber: block, logIndex: logIndex ?? 0, removed: false }]
          : []
      })
      return Promise.resolve(matching)
    },
  }
}

/** A handover whose bytes are `byte` repeated, of `user` to `resolverOperator`, at `blockNumber` and `logIndex`. */
export function sealedAt(
  byte: number,
  blockNumber: bigint,
  { logIndex = 0, user = ACCOUNT, resolverOperator = OPERATOR } = {},
): SealedLog {
  const handover = `0x${byte.toString(16).padStart(2, "0").repeat(1714)}` as const
  return { user, resolverOperator, handover, blockNumber, logIndex }
}

/**
 * The indexer's deps on a chain at `chain.head` that holds `logs`, where `NAME_REGISTRY` points at
 * `METADATA_REGISTRY`.
 */
export function indexerDeps(logs: SealedLog[], chain: { head: bigint }, store: ResolverStore) {
  const client = sealedLogsClient(logs, chain)
  const publicClient = {
    ...client,
    readContract: ({ address, functionName }: { address: Address; functionName: string }) =>
      address === NAME_REGISTRY && functionName === "accountMetadataRegistry"
        ? Promise.resolve(METADATA_REGISTRY)
        : Promise.reject(new Error(`unexpected read ${functionName}`)),
  } as unknown as PublicClient
  const deps: HandoverIndexDeps = {
    config: {
      nameRegistryAddress: EthAddress.fromString(NAME_REGISTRY),
      operatorAddress: EthAddress.fromString(OPERATOR),
    },
    publicClient,
    store,
    log: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    } as unknown as HandoverIndexDeps["log"],
  }
  return { deps, client }
}
