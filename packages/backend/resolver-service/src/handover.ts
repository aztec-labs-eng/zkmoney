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
import type { HandoverLookup } from "./resolver_store.js"

/** The blocks of one indexer query. A longer tail than this means the index is behind. */
const TAIL_CHUNK_BLOCKS = 10_000n

/**
 * Why a resolve cannot take its handover from the index: the indexer has not run yet, so the resolve is refused, or
 * the index holds no handover of the account, or the indexed handover does not open to the record's shared secret,
 * so the resolve reads the blocks after the cursor.
 */
export type HandoverIndexMiss = "no_cursor" | "not_indexed" | "indexed_mismatch"

/**
 * Imports the operator's private key as a native, non-extractable key. It refuses a runtime without native
 * MLKEM1024-P384, where the import yields a JS key.
 */
export async function importOperatorKey(
  privateKey: Uint8Array,
  kem?: Parameters<typeof importOperatorPrivateKey>[1],
): Promise<CryptoKey> {
  const key = await importOperatorPrivateKey(privateKey, kem)
  if (!(key instanceof CryptoKey)) {
    throw new Error(
      `Node ${process.version} has no native MLKEM1024-P384; the gateway needs Node 24.22 or later`,
    )
  }
  return key
}

/**
 * The resolver shared secret that the name's account sealed to this operator. It opens the account's handover in
 * `indexed` with the operator's key and checks it against the shared secret commitment of the account's record. When
 * the index holds no handover that passes, it reads the account's latest handover in the blocks after the index's
 * cursor, and checks that one. The index alone never decides the shared secret. Before the indexer's first run there
 * is no cursor, and it refuses the name.
 */
export async function openAccountSharedSecret(
  deps: Pick<GatewayDeps, "config" | "publicClient" | "operatorKey" | "chainId" | "log">,
  { registry, userAddress: account, user }: NameRegistration,
  indexed: HandoverLookup,
): Promise<Fr> {
  const context: ResolverSharedSecretContext = {
    chainId: deps.chainId,
    registry,
    account,
    operator: deps.config.operatorAddress.toString() as Address,
  }
  if (indexed.cursor === undefined) {
    deps.log.warn("handover index miss: the indexer has not run", {
      reason: "no_cursor",
      registry,
      account,
      operator: context.operator,
    })
    throw new Error(`the handover indexer has not run for ${context.operator} in ${registry}`)
  }
  const commitment = hexToBigInt(user.sharedSecretCommitment)
  if (indexed.handover !== undefined) {
    const sharedSecret = await openAndCheck(
      deps.operatorKey,
      hexToBytes(indexed.handover.handover),
      context,
      commitment,
    ).catch(() => undefined)
    if (sharedSecret !== undefined) {
      return sharedSecret
    }
  }
  const miss: HandoverIndexMiss =
    indexed.handover === undefined ? "not_indexed" : "indexed_mismatch"
  const handover = await readTail(deps, context, indexed.cursor, miss)
  return openAndCheck(deps.operatorKey, handover, context, commitment)
}

/**
 * The account's latest handover to the operator in the blocks after `cursor`. Every record has one: the write that
 * creates a record or changes its shared secret emits it.
 */
async function readTail(
  { publicClient, log }: Pick<GatewayDeps, "publicClient" | "log">,
  { registry, account, operator }: ResolverSharedSecretContext,
  cursor: bigint,
  miss: HandoverIndexMiss,
): Promise<Uint8Array> {
  const fromBlock = cursor + 1n
  // Read after the record, so the range holds the handover of the record's latest write.
  const toBlock = await publicClient.getBlockNumber({ cacheTime: 0 })
  const fields = { reason: miss, registry, account, operator, fromBlock, toBlock }
  if (toBlock - fromBlock + 1n > TAIL_CHUNK_BLOCKS) {
    log.warn("handover index miss: the index is behind", fields)
  } else {
    log.info("handover index miss", fields)
  }
  const handover = await readLatestResolverSharedSecretHandover(
    publicClient,
    registry,
    account,
    operator,
    { fromBlock, toBlock },
  )
  if (handover === undefined) {
    throw new Error(`no ResolverSharedSecretSealed of ${account} to ${operator} in ${registry}`)
  }
  return hexToBytes(handover)
}

/**
 * The shared secret in the handover, opened with the operator's key, once its commitment for the account is
 * `commitment`.
 */
async function openAndCheck(
  key: CryptoKey,
  handover: Uint8Array,
  context: ResolverSharedSecretContext,
  commitment: bigint,
): Promise<Fr> {
  let sharedSecret: Fr
  try {
    sharedSecret = await openResolverSharedSecret(key, handover, context)
  } catch {
    throw new Error(
      `the key of resolver operator ${context.operator} does not open the handover of ${context.account}`,
    )
  }
  if (
    (await deriveSharedSecretCommitment(sharedSecret, context.account)).toBigInt() !== commitment
  ) {
    throw new Error(
      `the resolver shared secret of ${context.account} does not match the shared secret commitment of its record`,
    )
  }
  return sharedSecret
}
