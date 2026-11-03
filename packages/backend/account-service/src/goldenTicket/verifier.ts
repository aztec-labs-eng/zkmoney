/**
 * Server side of the golden ticket: rebuild the circuit's public-input vector from the request and
 * the service's own configuration, and verify the UltraHonk proof against the key pinned in core.
 * The circuit lives in packages/contracts/circuits/golden_ticket; the field order here is its ABI.
 */
import { Barretenberg, UltraHonkVerifierBackend } from "@aztec-foundation/bb.js"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { defaultFetch } from "@aztec-labs/foundation/json-rpc/client"
import { createAztecNodeClient } from "@aztec-labs/stdlib/interfaces/client"
import type { Address, Hex } from "viem"
import type { ArtifactPinResolverInput } from "@obsidion/config-client"
import { AZTEC_API_KEY_HEADER, GOLDEN_TICKET_VK_BASE64 } from "@obsidion/core/constants"
import { HttpError } from "../httpError.js"

export interface GoldenTicketConfig {
  /** Minimum paylink amount, in the token's atomic units. */
  threshold: bigint
  /** L2 token address the note must carry, as a 32-byte field. */
  token: Hex
  /** The version's current direct then email paylink class ids, 32-byte fields. */
  classIds: [Hex, Hex]
  /** The version's reviewed artifact manifest, which lists the older paylink classes a ticket may name. */
  artifactManifest?: ArtifactPinResolverInput
  nodeUrl: string
  /** Gateway credential loaded from account-service's scoped AZTEC_NODE_API_KEY. */
  nodeApiKey?: string
  /** How many blocks behind the tip a proof's root may be. */
  rootWindowBlocks: number
  /** Redemption refused and no offer advertised; tickets already redeemed keep pricing their claims. */
  paused: boolean
}

export interface GoldenTicketClaim {
  root: Hex
  owner: Address
  nullifier: Hex
  /** Direct then email class ids the proof was made for, as {@link acceptedClassIds} admits them. */
  classIds: readonly [Hex, Hex]
}

const field = (v: bigint | string): Hex => `0x${BigInt(v).toString(16).padStart(64, "0")}`

/** Public inputs as bb.js emits them: the circuit's public params in order, then its return. */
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

/** Artifact names the reviewed manifest lists paylink classes under, direct then email. */
export const PAYLINK_ARTIFACT_NAMES = ["PaylinkDirect", "PaylinkEmail"] as const

/** The reviewed classes under an artifact name: config-client's `createArtifactCatalog(...).classIds`. */
export type ReviewedClassIds = (artifactName: string) => Promise<string[]>

/**
 * The class pair a ticket's proof is checked against. Each slot takes its flavor's current class or
 * an older one the version's reviewed manifest lists under that flavor, so a link made before a class
 * roll proves under its own class. No pair means the current pair, which never waits on the manifest.
 */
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

/** Verifies against a key pinned in core, so the service needs no circuit. */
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
    // bb rejects malformed proofs by throwing; to the route that is just "not a proof".
    return false
  }
}

/** The two node reads the route needs to authenticate the proof's note-tree root. */
export interface GoldenTicketChain {
  latestBlock(): Promise<number>
  noteHashTreeRoot(blockNumber: number): Promise<Hex | undefined>
}

export function aztecNodeChain(nodeUrl: string, nodeApiKey?: string): GoldenTicketChain {
  const rpcFetch: typeof defaultFetch | undefined = nodeApiKey
    ? (host, body, headers, noRetry) =>
        defaultFetch(host, body, { ...headers, [AZTEC_API_KEY_HEADER]: nodeApiKey }, noRetry)
    : undefined
  // Use the pinned client's namespace, batching and response decoding for both reads.
  const node = createAztecNodeClient(nodeUrl, { fetch: rpcFetch })
  return {
    latestBlock: () => node.getBlockNumber(),
    noteHashTreeRoot: async (blockNumber) => {
      const data = await node.getBlockData(BlockNumber(blockNumber))
      return data?.header.state.partial.noteHashTree.root.toString() as Hex | undefined
    },
  }
}
