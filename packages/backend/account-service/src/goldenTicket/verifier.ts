import { Barretenberg, UltraHonkVerifierBackend } from "@aztec-foundation/bb.js"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { defaultFetch } from "@aztec-labs/foundation/json-rpc/client"
import { createAztecNodeClient } from "@aztec-labs/stdlib/interfaces/client"
import type { Address, Hex } from "viem"
import type { ArtifactPinResolverInput } from "@obsidion/config-client"
import { AZTEC_API_KEY_HEADER, GOLDEN_TICKET_VK_BASE64 } from "@obsidion/core/constants"
import { HttpError } from "../httpError.js"

export interface GoldenTicketConfig {
  threshold: bigint
  token: Hex
  classIds: [Hex, Hex]
  artifactManifest?: ArtifactPinResolverInput
  nodeUrl: string
  nodeApiKey?: string
  rootWindowBlocks: number
  paused: boolean
}

export interface GoldenTicketClaim {
  root: Hex
  owner: Address
  nullifier: Hex
  classIds: readonly [Hex, Hex]
}

const field = (v: bigint | string): Hex => `0x${BigInt(v).toString(16).padStart(64, "0")}`

export function goldenTicketPublicInputs(
  config: Pick<GoldenTicketConfig, "threshold" | "token">,
  claim: GoldenTicketClaim,
): Hex[] {
  return [
    field(claim.root),
    field(config.threshold),
    field(config.token),
    field(claim.classIds[0]),
    field(claim.classIds[1]),
    field(claim.owner),
    field(claim.nullifier),
  ]
}

export const PAYLINK_ARTIFACT_NAMES = ["PaylinkDirect", "PaylinkEmail"] as const

export type ReviewedClassIds = (artifactName: string) => Promise<string[]>

export async function acceptedClassIds(
  config: Pick<GoldenTicketConfig, "classIds">,
  reviewed: ReviewedClassIds,
  requested?: readonly [string, string],
): Promise<[Hex, Hex]> {
  if (!requested) return config.classIds
  const slots = requested.map(async (requestedId, i) => {
    const classId = requestedId.toLowerCase() as Hex
    if (classId === config.classIds[i]!.toLowerCase()) return classId
    const listed = await reviewed(PAYLINK_ARTIFACT_NAMES[i]!).catch((err: unknown) => {
      console.warn("[golden-ticket] reviewed artifact manifest unavailable:", String(err))
      throw new HttpError(503, "ticket_classes_unavailable")
    })
    if (!listed.includes(classId)) throw new HttpError(400, "ticket_class_unreviewed")
    return classId
  })
  return (await Promise.all(slots)) as [Hex, Hex]
}

let apiPromise: Promise<Barretenberg> | undefined
function api(): Promise<Barretenberg> {
  apiPromise ??= Barretenberg.new({ threads: 1 }).catch((err) => {
    apiPromise = undefined
    throw err
  })
  return apiPromise
}

export function verifyGoldenTicketProof(proof: Hex, publicInputs: Hex[]): Promise<boolean> {
  return verifyUltraHonkProof(GOLDEN_TICKET_VK_BASE64, proof, publicInputs)
}

export async function verifyUltraHonkProof(
  vkBase64: string,
  proof: Hex,
  publicInputs: Hex[],
): Promise<boolean> {
  if (!vkBase64) throw new Error("verification key is not pinned")
  const backend = new UltraHonkVerifierBackend(await api())
  try {
    return await backend.verifyProof({
      proof: new Uint8Array(Buffer.from(proof.slice(2), "hex")),
      publicInputs,
      verificationKey: new Uint8Array(Buffer.from(vkBase64, "base64")),
    })
  } catch {
    return false
  }
}

export interface GoldenTicketChain {
  latestBlock(): Promise<number>
  noteHashTreeRoot(blockNumber: number): Promise<Hex | undefined>
}

export function aztecNodeChain(nodeUrl: string, nodeApiKey?: string): GoldenTicketChain {
  const rpcFetch: typeof defaultFetch | undefined = nodeApiKey
    ? (host, body, headers, noRetry) =>
        defaultFetch(host, body, { ...headers, [AZTEC_API_KEY_HEADER]: nodeApiKey }, noRetry)
    : undefined
  const node = createAztecNodeClient(nodeUrl, { fetch: rpcFetch })
  return {
    latestBlock: () => node.getBlockNumber(),
    noteHashTreeRoot: async (blockNumber) => {
      const data = await node.getBlockData(BlockNumber(blockNumber))
      return data?.header.state.partial.noteHashTree.root.toString() as Hex | undefined
    },
  }
}
