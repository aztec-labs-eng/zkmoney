import type { Fr } from "@aztec-labs/foundation/curves/bn254"

import {
  type ResolverSharedSecretContext,
  deriveSharedSecretCommitment,
  importOperatorPrivateKey,
  openResolverSharedSecret,
} from "@obsidion/l1-contracts/resolver_shared_secret.js"
import { readLatestResolverSharedSecretHandover } from "@obsidion/l1-contracts/resolver_shared_secret_events.js"

import { type Address, hexToBigInt, hexToBytes } from "viem"

import type { GatewayDeps } from "./gateway.js"
import type { NameRegistration } from "./registry_reads.js"

/**
 * Imports the operator's private keys as native, non-extractable keys. It refuses a runtime without native
 * MLKEM1024-P384, where the import yields a JS key.
 */
export async function importOperatorKeys(
  privateKeys: Uint8Array[],
  kem?: Parameters<typeof importOperatorPrivateKey>[1],
): Promise<CryptoKey[]> {
  return Promise.all(
    privateKeys.map(async (privateKey) => {
      const key = await importOperatorPrivateKey(privateKey, kem)
      if (!(key instanceof CryptoKey)) {
        throw new Error(
          `Node ${process.version} has no native MLKEM1024-P384; the gateway needs Node 24.22 or later`,
        )
      }
      return key
    }),
  )
}

/**
 * The resolver shared secret that the name's account sealed to this operator. It reads the account's latest handover to the
 * operator, from the cache or else from L1, opens it with the operator's current key or a retired one, and checks it
 * against the shared secret commitment of the account's record. Only a handover that passes enters the cache.
 */
export async function openAccountSharedSecret(
  deps: Pick<GatewayDeps, "config" | "publicClient" | "handovers" | "operatorKeys" | "log">,
  { registry, userAddress: account, user }: NameRegistration,
): Promise<Fr> {
  const { config, publicClient, handovers, log } = deps
  const operator = config.operatorAddress.toString() as Address
  const cacheKey = [registry, account, operator, user.sharedSecretCommitment]
    .join(":")
    .toLowerCase()
  const [chainId, cached] = await Promise.all([
    publicClient.getChainId(),
    handovers.get(cacheKey).catch((err: Error) => {
      log.warn(`handover cache read failed: ${err.message}`)
      return undefined
    }),
  ])
  const handover = cached ?? (await readHandover(deps, registry, account, operator))
  const sharedSecret = await openWithAnyKey(deps.operatorKeys, handover, {
    chainId: BigInt(chainId),
    registry,
    account,
    operator,
  })
  if (
    (await deriveSharedSecretCommitment(sharedSecret, account)).toBigInt() !==
    hexToBigInt(user.sharedSecretCommitment)
  ) {
    throw new Error(
      `the resolver shared secret of ${account} does not match the shared secret commitment of its record`,
    )
  }
  if (cached === undefined) {
    await handovers.set(cacheKey, handover).catch((err: Error) => {
      log.warn(`handover cache write failed: ${err.message}`)
    })
  }
  return sharedSecret
}

/**
 * The account's latest handover to the operator on L1. Every record has one: the write that creates a record or changes
 * its shared secret emits it.
 */
async function readHandover(
  { config, publicClient }: Pick<GatewayDeps, "config" | "publicClient">,
  registry: Address,
  account: Address,
  operator: Address,
): Promise<Uint8Array> {
  const handover = await readLatestResolverSharedSecretHandover(
    publicClient,
    registry,
    account,
    operator,
    {
      fromBlock: config.handoverFromBlock,
      toBlock: await publicClient.getBlockNumber(),
    },
  )
  if (handover === undefined) {
    throw new Error(`no ResolverSharedSecretSealed of ${account} to ${operator} in ${registry}`)
  }
  return hexToBytes(handover)
}

/** The shared secret in the handover, opened with the first of `keys` that it was sealed to. */
async function openWithAnyKey(
  keys: CryptoKey[],
  handover: Uint8Array,
  context: ResolverSharedSecretContext,
): Promise<Fr> {
  for (const key of keys) {
    try {
      return await openResolverSharedSecret(key, handover, context)
    } catch {
      // Sealed to another key, or not a handover.
    }
  }
  throw new Error(
    `no key of resolver operator ${context.operator} opens the handover of ${context.account}`,
  )
}
