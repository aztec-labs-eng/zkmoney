import { Fr } from "@aztec-labs/foundation/curves/bn254"

import {
  type ResolverSharedSecretContext,
  deriveSharedSecretCommitment,
  generateOperatorKeyPair,
  sealResolverSharedSecret,
} from "@obsidion/l1-contracts/resolver_shared_secret.js"

import type { Address, Hex } from "viem"

import { importOperatorKeys } from "./handover.js"

export const CHAIN_ID = 31337
export const METADATA_REGISTRY: Address = "0x00000000000000000000000000000000000000e2"
export const ACCOUNT: Address = "0x00000000000000000000000000000000000000e3"
export const OPERATOR: Address = "0x00000000000000000000000000000000000000e4"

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
  const [privateKey] = await importOperatorKeys([pair.privateKey])
  return { privateKey: privateKey!, publicKey: pair.publicKey }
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

export type SealedLog = { user: Address; resolverOperator: Address; handover: Hex }

/** A `ResolverSharedSecretSealed` of a shared secret sealed to `key` under `context`, emitted for `ACCOUNT` and `OPERATOR`. */
export async function sealed(
  key: OperatorKey,
  sharedSecret: Fr,
  context: Partial<ResolverSharedSecretContext> = {},
): Promise<SealedLog> {
  return {
    user: ACCOUNT,
    resolverOperator: OPERATOR,
    handover: await sealResolverSharedSecret(key.publicKey, sharedSecret, {
      ...CONTEXT,
      ...context,
    }),
  }
}

const sameAddress = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase()

/** The L1 reads that find `ResolverSharedSecretSealed`: `getContractEvents` answers its query from `logs`, by its topics. */
export function sealedLogsClient(logs: SealedLog[]) {
  const queries: { fromBlock: bigint; toBlock: bigint }[] = []
  return {
    queries,
    getChainId: () => Promise.resolve(CHAIN_ID),
    getBlockNumber: () => Promise.resolve(BigInt(logs.length)),
    getContractEvents: (query: {
      eventName: string
      args: { user: Address; resolverOperator: Address }
      fromBlock: bigint
      toBlock: bigint
    }) => {
      if (query.eventName !== "ResolverSharedSecretSealed") {
        throw new Error(`unexpected event ${query.eventName}`)
      }
      queries.push({ fromBlock: query.fromBlock, toBlock: query.toBlock })
      const matching = logs.flatMap((args, index) =>
        sameAddress(args.user, query.args.user) &&
        sameAddress(args.resolverOperator, query.args.resolverOperator)
          ? [{ args, blockNumber: BigInt(index + 1), logIndex: 0, removed: false }]
          : [],
      )
      return Promise.resolve(matching)
    },
  }
}
