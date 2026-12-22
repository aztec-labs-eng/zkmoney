import type { ContractArtifact, FieldLike } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"

export type PaylinkNoteData = {
  amount: bigint
  from_claimable: bigint
  until_claimable: bigint
}

export type PaylinkClaimWindowStatus = "gracePeriod" | "claimable" | "expired"

export type RawPaylinkNote = {
  hash: Fr
  sender_hash: Fr
  data: Fr
  refundable_until: Fr
  oidc_key_registry: AztecAddress
  vkey_hash: Fr
  token_address: AztecAddress
}

export type PaylinkNoteView = RawPaylinkNote & {
  amount: bigint
  tokenAddress: AztecAddress
  claimableFrom: number
  claimableUntil: number
  validUntil: string
  expiresAt: number
  refundableUntil: number
  isInGracePeriod: boolean
  isClaimable: boolean
  isExpired: boolean
  isRefundable: boolean
  status: PaylinkClaimWindowStatus
}

function fieldToBytes(data: FieldLike): Buffer {
  return toFr(data).toBuffer()
}

function toFr(data: FieldLike): Fr {
  return data instanceof Fr ? data : Fr.fromString(String(data))
}

function fieldToBigInt(data: FieldLike): bigint {
  return toFr(data).toBigInt()
}

export function unpackPaylinkData(data: FieldLike): PaylinkNoteData {
  const bytes = fieldToBytes(data)
  if (bytes.length !== 32) {
    throw new Error(`unpackPaylinkData: expected 32-byte field, got ${bytes.length}`)
  }

  let amount = 0n
  for (let i = 0; i < 16; i++) {
    amount = amount * 256n + BigInt(bytes[i]!)
  }

  let from_claimable = 0n
  for (let i = 0; i < 8; i++) {
    from_claimable = from_claimable * 256n + BigInt(bytes[16 + i]!)
  }

  let until_claimable = 0n
  for (let i = 0; i < 8; i++) {
    until_claimable = until_claimable * 256n + BigInt(bytes[24 + i]!)
  }

  return { amount, from_claimable, until_claimable }
}

export function packPaylinkData(amount: bigint, fromClaimable: bigint, untilClaimable: bigint): Fr {
  return new Fr((amount << 128n) | (fromClaimable << 64n) | untilClaimable)
}

export function paylinkSenderHash(sender: AztecAddress): Promise<Fr> {
  return poseidon2Hash([sender.toField()])
}

const TERMS_SEPARATOR = 0x504c544d

export function paylinkTerms(note: RawPaylinkNote): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [
      note.hash,
      note.sender_hash,
      note.data,
      note.refundable_until,
      note.oidc_key_registry.toField(),
      note.vkey_hash,
      note.token_address.toField(),
    ],
    TERMS_SEPARATOR,
  )
}

export async function assertPaylinkTerms(
  link: { terms?: Fr },
  note: RawPaylinkNote,
): Promise<void> {
  if (link.terms && !(await paylinkTerms(note)).equals(link.terms)) {
    throw new WalletError("paylink.termsMismatch")
  }
}

export async function claimTermsArgs(
  artifact: ContractArtifact,
  link: { terms?: Fr },
  readNote: () => Promise<RawPaylinkNote>,
): Promise<Fr[]> {
  const claim = artifact.functions.find((f) => f.name === "claim")
  if (!claim?.parameters.some((p) => p.name === "terms")) return []
  return [link.terms ?? (await paylinkTerms(await readNote()))]
}

export function buildPaylinkNoteView(
  raw: RawPaylinkNote,
  nowSec: number = Math.floor(Date.now() / 1000),
): PaylinkNoteView {
  const { amount, from_claimable, until_claimable } = unpackPaylinkData(raw.data)
  const claimableFrom = Number(from_claimable)
  const claimableUntil = Number(until_claimable)
  const refundableUntil = Number(fieldToBigInt(raw.refundable_until))
  const isInGracePeriod = nowSec < claimableFrom
  const isExpired = nowSec > claimableUntil
  const isClaimable = !isInGracePeriod && !isExpired
  const isRefundable = nowSec <= refundableUntil || isExpired

  const status: PaylinkClaimWindowStatus = isInGracePeriod
    ? "gracePeriod"
    : isExpired
    ? "expired"
    : "claimable"

  return {
    ...raw,
    amount,
    tokenAddress: raw.token_address,
    claimableFrom,
    claimableUntil,
    validUntil: new Date(claimableUntil * 1000).toISOString(),
    expiresAt: claimableUntil,
    refundableUntil,
    isInGracePeriod,
    isClaimable,
    isExpired,
    isRefundable,
    status,
  }
}
