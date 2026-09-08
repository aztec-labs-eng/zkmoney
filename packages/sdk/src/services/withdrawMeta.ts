/**
 * The oxide token's `withdraw` carries a 7-Field `meta` passthrough that lands unparsed in the
 * withdrawer's own private `Withdraw` event. It exists so a wallet syncing a fresh PXE can rebuild
 * every withdrawal it made. The event's tx hash re-derives everything about a direct withdrawal, so
 * one sends all-zero meta. A swap-on-withdraw burns to a counterfactual escrow whose address
 * commits to values nothing else on chain records, so its meta carries them, in the envelope of
 * `transferMeta.ts` (version byte, `[type][len][value]` entries, terminator):
 *
 *   0x10 swap escrow — recipient (20) · route (1) · nonce index (4, BE) · factory (20) ·
 *                      relayer tip in whole DAI (2, BE)
 *
 * The recovery address is left out: it derives from the master secret and the nonce, and the
 * reader proves the decoded meta by predicting the escrow against the event's `l1_recipient`.
 * Decoding is total — any input yields a WithdrawMeta, never a throw.
 */

import { Fr } from "@aztec/aztec.js/fields"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { WITHDRAW_META_LEN } from "@obsidion/core/constants"
import { type Address, bytesToHex, getAddress, hexToBytes } from "viem"
import {
  SWAP_ON_WITHDRAW_OUTPUTS,
  type SwapOnWithdrawOutput,
} from "../oxide/swapOnWithdrawQuote.js"
import { swapRouteForOutput } from "../oxide/swapOnWithdraw.js"
import { packMetaFields, unpackMetaFields } from "./transferMeta.js"

const BYTES_PER_FIELD = 31
const META_CAPACITY = WITHDRAW_META_LEN * BYTES_PER_FIELD

const TLV_VERSION = 0x01
const TYPE_END = 0x00
const TYPE_SWAP_ESCROW = 0x10

const ADDRESS_LEN = 20
const SWAP_ENTRY_LEN = ADDRESS_LEN + 1 + 4 + ADDRESS_LEN + 2
const NONCE_INDEX_LIMIT = 1n << 32n
const TIP_DAI_LIMIT = 1n << 16n
const DAI = 10n ** 18n

export interface SwapWithdrawMeta {
  kind: "swap"
  /** Where the swap output lands. */
  recipient: Address
  output: SwapOnWithdrawOutput
  /** The wallet's swap-withdrawal index; the escrow nonce is this as bytes32. */
  nonceIndex: bigint
  /** The `SwapEscrowFactory` the escrow address was derived from. */
  factory: Address
  /** Base units; a whole number of DAI. */
  relayerTip: bigint
}

export type WithdrawMeta = { kind: "direct" } | SwapWithdrawMeta

const DIRECT: WithdrawMeta = { kind: "direct" }

export function emptyWithdrawMeta(): Fr[] {
  return Array.from({ length: WITHDRAW_META_LEN }, () => Fr.ZERO)
}

export function buildWithdrawMeta(meta: WithdrawMeta): Fr[] {
  if (meta.kind === "direct") return emptyWithdrawMeta()
  if (meta.nonceIndex < 0n || meta.nonceIndex >= NONCE_INDEX_LIMIT) {
    throw new Error(`withdraw meta: nonce index out of range: ${meta.nonceIndex}`)
  }
  const tipDai = meta.relayerTip / DAI
  if (meta.relayerTip < 0n || meta.relayerTip % DAI !== 0n || tipDai >= TIP_DAI_LIMIT) {
    throw new Error(
      `withdraw meta: relayer tip must be whole DAI below ${TIP_DAI_LIMIT}: ${meta.relayerTip}`,
    )
  }
  const buf = Buffer.alloc(META_CAPACITY)
  buf[0] = TLV_VERSION
  buf[1] = TYPE_SWAP_ESCROW
  buf[2] = SWAP_ENTRY_LEN
  let pos = 3
  Buffer.from(hexToBytes(meta.recipient)).copy(buf, pos)
  pos += ADDRESS_LEN
  buf[pos++] = swapRouteForOutput(meta.output)
  buf.writeUInt32BE(Number(meta.nonceIndex), pos)
  pos += 4
  Buffer.from(hexToBytes(meta.factory)).copy(buf, pos)
  pos += ADDRESS_LEN
  buf.writeUInt16BE(Number(tipDai), pos)
  return packMetaFields(buf, WITHDRAW_META_LEN)
}

export function decodeWithdrawMeta(meta: readonly FieldLike[] | undefined): WithdrawMeta {
  const buf = unpackMetaFields(meta, WITHDRAW_META_LEN)
  if (!buf || buf[0] !== TLV_VERSION) return DIRECT
  let pos = 1
  while (pos + 1 < META_CAPACITY) {
    const type = buf[pos]!
    if (type === TYPE_END) break
    const len = buf[pos + 1]!
    const end = pos + 2 + len
    if (end > META_CAPACITY) break
    if (type === TYPE_SWAP_ESCROW && len === SWAP_ENTRY_LEN) {
      return decodeSwapEntry(buf.subarray(pos + 2, end)) ?? DIRECT
    }
    pos = end
  }
  return DIRECT
}

function decodeSwapEntry(value: Buffer): SwapWithdrawMeta | undefined {
  let pos = 0
  const recipient = getAddress(bytesToHex(value.subarray(pos, pos + ADDRESS_LEN)))
  pos += ADDRESS_LEN
  const route = value[pos++]!
  const output = SWAP_ON_WITHDRAW_OUTPUTS.find((o) => swapRouteForOutput(o) === route)
  if (!output) return undefined
  const nonceIndex = BigInt(value.readUInt32BE(pos))
  pos += 4
  const factory = getAddress(bytesToHex(value.subarray(pos, pos + ADDRESS_LEN)))
  pos += ADDRESS_LEN
  const relayerTip = BigInt(value.readUInt16BE(pos)) * DAI
  return { kind: "swap", recipient, output, nonceIndex, factory, relayerTip }
}
