/**
 * Server side of the golden ticket: rebuild the circuit's public-input vector from the request and
 * the service's own configuration, and verify the UltraHonk proof against the key pinned in core.
 * The circuit lives in packages/contracts/circuits/golden_ticket; the field order here is its ABI.
 */
import { Barretenberg, UltraHonkVerifierBackend } from "@aztec/bb.js"
import type { Address, Hex } from "viem"
import { GOLDEN_TICKET_VK_BASE64 } from "@obsidion/core/constants"

export interface GoldenTicketConfig {
  /** Minimum paylink amount, in the token's atomic units. */
  threshold: bigint
  /** L2 token address the note must carry, as a 32-byte field. */
  token: Hex
  /** Direct then email paylink class ids, 32-byte fields. */
  classIds: [Hex, Hex]
  nodeUrl: string
  /** How many blocks behind the tip a proof's root may be. */
  rootWindowBlocks: number
  /** Redemption refused and no offer advertised; tickets already redeemed keep pricing their claims. */
  paused: boolean
}

export interface GoldenTicketClaim {
  root: Hex
  owner: Address
  nullifier: Hex
}

const field = (v: bigint | string): Hex => `0x${BigInt(v).toString(16).padStart(64, "0")}`

/** Public inputs as bb.js emits them: the circuit's public params in order, then its return. */
export function goldenTicketPublicInputs(
  config: GoldenTicketConfig,
  claim: GoldenTicketClaim,
): Hex[] {
  return [
    field(claim.root),
    field(config.threshold),
    field(config.token),
    field(config.classIds[0]),
    field(config.classIds[1]),
    field(claim.owner),
    field(claim.nullifier),
  ]
}

let apiPromise: Promise<Barretenberg> | undefined
function api(): Promise<Barretenberg> {
  apiPromise ??= Barretenberg.new({ threads: 1 }).catch((err) => {
    apiPromise = undefined
    throw err
  })
  return apiPromise
}

export async function verifyGoldenTicketProof(proof: Hex, publicInputs: Hex[]): Promise<boolean> {
  if (!GOLDEN_TICKET_VK_BASE64) throw new Error("GOLDEN_TICKET_VK_BASE64 is not pinned")
  const backend = new UltraHonkVerifierBackend(await api())
  try {
    return await backend.verifyProof({
      proof: new Uint8Array(Buffer.from(proof.slice(2), "hex")),
      publicInputs,
      verificationKey: new Uint8Array(Buffer.from(GOLDEN_TICKET_VK_BASE64, "base64")),
    })
  } catch {
    // bb rejects malformed proofs by throwing; to the route that is just "not a proof".
    return false
  }
}

/** The two node reads the route needs, over raw JSON-RPC so the service carries no Aztec client. */
export interface GoldenTicketChain {
  latestBlock(): Promise<number>
  noteHashTreeRoot(blockNumber: number): Promise<Hex | undefined>
}

export function aztecNodeChain(
  nodeUrl: string,
  fetchImpl: typeof fetch = fetch,
): GoldenTicketChain {
  const rpc = async (method: string, params: unknown[]) => {
    const res = await fetchImpl(nodeUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
    if (!res.ok) throw new Error(`aztec node ${method}: HTTP ${res.status}`)
    const body = (await res.json()) as { result?: unknown; error?: { message?: string } }
    if (body.error) throw new Error(`aztec node ${method}: ${body.error.message ?? "error"}`)
    return body.result
  }
  return {
    latestBlock: async () => Number(await rpc("node_getBlockNumber", [])),
    noteHashTreeRoot: async (blockNumber) => {
      const data = (await rpc("node_getBlockData", [blockNumber])) as {
        header?: { state?: { partial?: { noteHashTree?: { root?: string } } } }
      } | null
      const root = data?.header?.state?.partial?.noteHashTree?.root
      return root ? (root as Hex) : undefined
    },
  }
}
