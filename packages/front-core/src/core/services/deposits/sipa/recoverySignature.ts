import { toBufferBE } from "@aztec-labs/foundation/bigint-buffer"
import { keccak256 } from "@aztec-labs/foundation/crypto/keccak"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { secp256k1 } from "@noble/curves/secp256k1"
import { WalletError } from "../../../../engine/errors"

const ETH_SIGNED_MESSAGE_PREFIX = Buffer.from("\x19Ethereum Signed Message:\n32", "utf8")

function addressWord(address: EthAddress): Buffer {
  return Buffer.concat([Buffer.alloc(12), address.toBuffer()])
}

function assertNonce(nonce: Buffer) {
  if (nonce.length !== 32) {
    throw new WalletError("invariant", `recovery nonce must be 32 bytes, got ${nonce.length}`)
  }
}

export function buildRecoverErc20Digest(args: {
  contract: EthAddress
  chainId: bigint
  target: EthAddress
  token: EthAddress
  nonce: Buffer
}): Buffer {
  assertNonce(args.nonce)
  return keccak256(
    Buffer.concat([
      addressWord(args.contract),
      toBufferBE(args.chainId, 32),
      addressWord(args.target),
      addressWord(args.token),
      args.nonce,
    ]),
  )
}

export function signSipaRecovery(innerDigest: Buffer, recoveryPrivateKey: bigint): `0x${string}` {
  if (innerDigest.length !== 32) {
    throw new WalletError(
      "invariant",
      `recovery digest must be 32 bytes, got ${innerDigest.length}`,
    )
  }
  const prefixed = keccak256(Buffer.concat([ETH_SIGNED_MESSAGE_PREFIX, innerDigest]))
  const signature = secp256k1.sign(
    Uint8Array.from(prefixed),
    Uint8Array.from(toBufferBE(recoveryPrivateKey, 32)),
    { lowS: true },
  )
  const v = 27 + signature.recovery
  return `0x${signature.toCompactHex()}${v.toString(16).padStart(2, "0")}`
}
