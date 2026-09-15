/**
 * Running the leaves without proving them.
 *
 * The solver runs every constraint a proof would, and it does it in seconds rather than minutes, so
 * anything a test wants to know about what a leaf CLAIMS is answerable here. `nodePort` is the other
 * half — the one that proves — and it is what a test of the recursion needs.
 */

import { Noir } from "@aztec/noir-noir_js"

import { readArtifact } from "./nodePort"
import { fromPublicInputs, type RangeClaim } from "../../src/prove/tree/claim"
import {
  CLAIM_FIELDS,
  CURRENCY_START,
  DEST_START,
  HALO_BACK,
  INFLATE_START,
  REF_STATE_FIELDS,
  SENDER_START,
} from "../../src/prove/tree/constants"
import { toField } from "../../src/prove/tree/field"
import { planLeaves, type LeafPlan } from "../../src/prove/tree/plan"
import { findSender } from "../../src/prove/tree/sender"
import { compressBlocks, SHA256_IV } from "../../src/prove/tree/sha256"
import { CHAIN_START, leafInputMap } from "../../src/prove/tree/witness"
import { chunkBytes, leafWindow } from "../../src/prove/tree/window"
import type { CircuitId } from "../../src/prove/tree/port"

/**
 * A claim as `execute` returns it: the struct by name, where a proof gives the same values flat.
 *
 * Written back into `serialize` order rather than read field by field, so `fromPublicInputs` stays
 * the one definition of the layout and this cannot drift from it.
 */
export function claimFromAbi(value: unknown): RangeClaim {
  const s = value as Record<string, string | string[] | Record<string, string | boolean>>
  const flat = new Array<string>(CLAIM_FIELDS).fill(toField(0))
  const put = (at: number, v: string | boolean) =>
    (flat[at] = toField(v === true ? 1 : v === false ? 0 : v))

  put(0, s.first_index as string)
  put(1, s.chunk_count as string)
  put(2, s.start_offset as string)
  put(3, s.byte_len as string)
  for (let i = 0; i < 8; i++) {
    put(4 + i, (s.sha_state_in as string[])[i]!)
    put(12 + i, (s.sha_state_out as string[])[i]!)
  }
  put(20, s.kind as string)
  put(21, (s.body_digest as string[])[0]!)
  put(22, (s.body_digest as string[])[1]!)
  put(23, s.head_commit as string)
  put(24, s.fwd_halo_commit as string)
  put(25, s.tail_commit as string)
  put(26, s.back_halo_commit as string)
  put(27, s.cand_chain_in as string)
  put(28, s.cand_chain_out as string)
  put(29, s.cand_count as string)
  put(30, s.max_minor as string)
  for (let i = 0; i < REF_STATE_FIELDS; i++) {
    put(31 + i, (s.ref_state_in as string[])[i]!)
    put(31 + REF_STATE_FIELDS + i, (s.ref_state_out as string[])[i]!)
  }
  const dest = s.dest as Record<string, string | boolean>
  put(DEST_START, dest.iban as string)
  put(DEST_START + 1, dest.iban_split as boolean)
  put(DEST_START + 2, dest.sort as string)
  put(DEST_START + 3, dest.sort_split as boolean)
  put(DEST_START + 4, dest.account as string)
  put(DEST_START + 5, dest.account_split as boolean)
  put(INFLATE_START, s.inflate_bit_in as string)
  put(INFLATE_START + 1, s.inflate_bit_out as string)
  put(SENDER_START, s.sender_commit as string)
  put(CURRENCY_START, s.currency_mask as string)
  return fromPublicInputs(flat)
}

const CIRCUIT_OF = { sweep: "leaf", final: "leafFinal", base64: "leafB64" } as const

/**
 * Every leaf a body plans to, executed in order, chaining each one's outputs into the next. A swept
 * leaf that prints `@senderDomain` points at it, as `proveLeaves` does.
 */
export async function executeLeaves(
  body: Uint8Array,
  senderDomain?: string,
): Promise<{ plan: LeafPlan; claims: RangeClaim[] }> {
  const plan = planLeaves(body)
  const loaded = new Map<CircuitId, Noir>()
  const load = (id: CircuitId) => {
    const found = loaded.get(id)
    if (found) return found
    const noir = new Noir(readArtifact(id))
    loaded.set(id, noir)
    return noir
  }

  let shaState = Array.from(SHA256_IV)
  let candChain = CHAIN_START.candChain
  let refState = CHAIN_START.refState
  let inflateBit = CHAIN_START.inflateBit
  const claims: RangeClaim[] = []

  for (const chunk of plan.chunks) {
    const window = leafWindow(body, chunk)
    const sender =
      senderDomain && chunk.kind !== "base64"
        ? findSender(window, HALO_BACK + chunk.len, senderDomain)
        : null
    const inputs = leafInputMap({
      chunk,
      window,
      ...(sender ? { sender } : {}),
      shaStateIn: shaState,
      candChainIn: candChain,
      refStateIn: refState,
      inflateBitIn: inflateBit,
    })
    const { returnValue } = await load(CIRCUIT_OF[chunk.kind]).execute(inputs as never)
    const claim = claimFromAbi(returnValue)
    claims.push(claim)
    if (chunk.kind !== "final") shaState = compressBlocks(shaState, chunkBytes(body, chunk))
    candChain = claim.candChainOut
    refState = claim.refStateOut
    inflateBit = claim.inflateBitOut
  }
  return { plan, claims }
}
