import type { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { secp256k1 } from "@noble/curves/secp256k1"
import { sha256 } from "@noble/hashes/sha256"
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils"

export interface CardWithdrawalDomain {
  version: 1
  chainId: Fr
  rollupId: Uint8Array
  programIdHash: Uint8Array
  token: AztecAddress
  settlementBuffer: AztecAddress
}
export interface CardFastWithdrawal {
  domain: CardWithdrawalDomain
  vault: AztecAddress
  cardholder: AztecAddress
  controllerEpoch: bigint
  actionNonce: bigint
  amount: bigint
  recipient: AztecAddress
  expiresAt: bigint
}
export interface CardNativeKey {
  keyId: number
  publicKeyX: Uint8Array
  publicKeyY: Uint8Array
}
const tag = utf8ToBytes("zk.money/card/fast-withdrawal/v1\0")
const fixed = (value: Uint8Array, length: number) => {
  if (!(value instanceof Uint8Array) || value.length !== length)
    throw new Error("card_withdrawal_invalid_bytes")
  return value
}
const integer = (value: bigint, length: number) => {
  if (typeof value !== "bigint" || value < 0n || value >= 1n << BigInt(8 * length))
    throw new Error("card_withdrawal_integer_out_of_range")
  const bytes = new Uint8Array(length)
  for (let i = length - 1; i >= 0; i--) {
    bytes[i] = Number(value & 255n)
    value >>= 8n
  }
  return bytes
}
const number = (bytes: Uint8Array) => bytes.reduce((value, byte) => value * 256n + BigInt(byte), 0n)
const address = (value: AztecAddress) => {
  if (value.isZero()) throw new Error("card_withdrawal_empty_address")
  return value.toBuffer()
}

/** Exact tagged Rollup identity from the shared protocol. The configured address never comes from a node's claim. */
export function cardRollupId(chainId: bigint, rollup: EthAddress, version: Fr): Uint8Array {
  if (rollup.isZero()) throw new Error("card_withdrawal_empty_rollup")
  return sha256(
    concatBytes(
      utf8ToBytes("zk.money/card/rollup/v1\0"),
      integer(chainId, 32),
      fixed(rollup.toBuffer(), 20),
      version.toBuffer(),
    ),
  )
}

/** Protocol v1 uses big-endian integers and the exact purpose tag from card_protocol/codec.nr. */
export function cardFastWithdrawalBytes(w: CardFastWithdrawal): Uint8Array {
  if (w.domain.version !== 1 || w.amount <= 0n) throw new Error("card_withdrawal_invalid_intent")
  return concatBytes(
    tag,
    integer(BigInt(w.domain.version), 2),
    w.domain.chainId.toBuffer(),
    fixed(w.domain.rollupId, 32),
    fixed(w.domain.programIdHash, 32),
    address(w.domain.token),
    address(w.domain.settlementBuffer),
    address(w.vault),
    address(w.cardholder),
    integer(w.controllerEpoch, 8),
    integer(w.actionNonce, 8),
    integer(w.amount, 16),
    address(w.recipient),
    integer(w.expiresAt, 8),
  )
}

export function decodeCardFastWithdrawal(bytes: Uint8Array): CardFastWithdrawal {
  fixed(bytes, 331)
  if (!tag.every((byte, index) => bytes[index] === byte))
    throw new Error("card_withdrawal_wrong_purpose")
  let offset = tag.length
  const take = (length: number) => {
    const value = bytes.slice(offset, offset + length)
    offset += length
    return value
  }
  const uint = (length: number) => number(take(length))
  const field = () => new Fr(uint(32))
  const addr = () => new AztecAddress(field())
  const version = uint(2)
  if (version !== 1n) throw new Error("card_withdrawal_wrong_version")
  const w: CardFastWithdrawal = {
    domain: {
      version: 1,
      chainId: field(),
      rollupId: take(32),
      programIdHash: take(32),
      token: addr(),
      settlementBuffer: addr(),
    },
    vault: addr(),
    cardholder: addr(),
    controllerEpoch: uint(8),
    actionNonce: uint(8),
    amount: uint(16),
    recipient: addr(),
    expiresAt: uint(8),
  }
  cardFastWithdrawalBytes(w)
  return w
}

export function cardFastWithdrawalDigest(w: CardFastWithdrawal): Uint8Array {
  return sha256(cardFastWithdrawalBytes(w))
}

/** The opaque gateway revision selects configured metadata. It is never a numeric key ID. */
export function cardNativeKeyHash(key: CardNativeKey): readonly [bigint, bigint] {
  const publicKey = concatBytes(fixed(key.publicKeyX, 32), fixed(key.publicKeyY, 32))
  secp256k1.ProjectivePoint.fromHex(concatBytes(new Uint8Array([4]), publicKey)).assertValidity()
  const hash = sha256(publicKey)
  return [number(hash.slice(0, 16)), number(hash.slice(16))]
}

/** Local cryptographic verification supplements the registry check. It does not grant registry authority. */
export function verifyCardFastWithdrawal(
  w: CardFastWithdrawal,
  key: CardNativeKey,
  signature: Uint8Array,
): void {
  if (!Number.isInteger(key.keyId) || key.keyId <= 0 || key.keyId > 0xffffffff)
    throw new Error("card_withdrawal_invalid_key_id")
  cardNativeKeyHash(key)
  const publicKey = concatBytes(new Uint8Array([4]), key.publicKeyX, key.publicKeyY)
  if (
    !secp256k1.verify(fixed(signature, 64), cardFastWithdrawalDigest(w), publicKey, { lowS: true })
  )
    throw new Error("card_withdrawal_invalid_signature")
}

/** These named structs follow the actual Noir ABI. The contract still verifies replay and expiry. */
export function cardFastWithdrawalArgs(
  w: CardFastWithdrawal,
  key: CardNativeKey,
  signature: Uint8Array,
) {
  verifyCardFastWithdrawal(w, key, signature)
  return [
    {
      domain: {
        version: BigInt(w.domain.version),
        chain_id: w.domain.chainId,
        rollup_id: [...w.domain.rollupId],
        program_id_hash: [...w.domain.programIdHash],
        token: w.domain.token,
        settlement_buffer: w.domain.settlementBuffer,
      },
      vault: w.vault,
      cardholder: w.cardholder,
      controller_epoch: w.controllerEpoch,
      action_nonce: w.actionNonce,
      amount: w.amount,
      recipient: w.recipient,
      expires_at: w.expiresAt,
    },
    {
      key_id: BigInt(key.keyId),
      public_key_x: [...key.publicKeyX],
      public_key_y: [...key.publicKeyY],
      signature: [...signature],
    },
  ] as const
}

export interface CardWithdrawalAuthority {
  /** Read from the accepted registry at the chain observation used for this action. */
  registry: {
    domain: readonly bigint[]
    programConfigHash: Fr
    profile: bigint
    protocolVersion: Fr
    key: readonly bigint[]
  }
  expectedProgramConfigHash: Fr
  expectedProtocolVersion: Fr
  blockTime: bigint
  control: { cardholder: AztecAddress; epoch: bigint; nonce: bigint }
}

export function cardWithdrawalDomainFields(domain: CardWithdrawalDomain): readonly bigint[] {
  fixed(domain.rollupId, 32)
  fixed(domain.programIdHash, 32)
  return [
    BigInt(domain.version),
    domain.chainId.toBigInt(),
    number(domain.rollupId.slice(0, 16)),
    number(domain.rollupId.slice(16)),
    number(domain.programIdHash.slice(0, 16)),
    number(domain.programIdHash.slice(16)),
    domain.token.toBigInt(),
    domain.settlementBuffer.toBigInt(),
  ]
}

/** Match observed chain state. The Vault repeats these checks when it executes the action. */
export function assertCardWithdrawalAuthority(
  w: CardFastWithdrawal,
  key: CardNativeKey,
  a: CardWithdrawalAuthority,
): void {
  cardFastWithdrawalBytes(w)
  const domain = cardWithdrawalDomainFields(w.domain)
  const registered = a.registry.key
  const hash = cardNativeKeyHash(key)
  if (
    a.registry.domain.length !== 8 ||
    !domain.every((field, index) => field === a.registry.domain[index]) ||
    a.expectedProgramConfigHash.isZero() ||
    !a.registry.programConfigHash.equals(a.expectedProgramConfigHash) ||
    !a.registry.protocolVersion.equals(a.expectedProtocolVersion) ||
    a.registry.profile !== 1n
  )
    throw new Error("card_withdrawal_wrong_program")
  integer(a.blockTime, 8)
  if (
    registered.length !== 7 ||
    registered[0] !== hash[0] ||
    registered[1] !== hash[1] ||
    registered[2] !== 1n ||
    registered[3] !== 3n ||
    registered[6] !== 0n ||
    a.blockTime < registered[4]! ||
    a.blockTime >= registered[5]!
  )
    throw new Error("card_withdrawal_inactive_key")
  integer(registered[4]!, 8)
  integer(registered[5]!, 8)
  integer(a.control.epoch, 8)
  integer(a.control.nonce, 8)
  if (
    !w.cardholder.equals(a.control.cardholder) ||
    !w.recipient.equals(a.control.cardholder) ||
    w.controllerEpoch !== a.control.epoch ||
    w.actionNonce !== a.control.nonce ||
    w.expiresAt < a.blockTime
  )
    throw new Error("card_withdrawal_stale_authority")
}
