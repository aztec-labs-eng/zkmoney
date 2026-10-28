import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { secp256k1 } from "@noble/curves/secp256k1"
import {
  keccak256,
  recoverMessageAddress,
  recoverTransactionAddress,
  recoverTypedDataAddress,
  toHex,
  type TransactionSerializable,
} from "viem"

// Mutable control surface for the mocked KMS client (hoisted above the mock).
const kms = vi.hoisted(() => ({
  spki: null as Buffer | null,
  keySpec: "ECC_SECG_P256K1" as string | undefined,
  keyUsage: "SIGN_VERIFY" as string | undefined,
  signingAlgorithms: ["ECDSA_SHA_256"] as string[] | undefined,
  signDigest: null as ((digest: Uint8Array) => Uint8Array) | null,
}))

vi.mock("@aws-sdk/client-kms", () => {
  class GetPublicKeyCommand {
    constructor(public input: unknown) {}
  }
  class SignCommand {
    constructor(public input: { Message: Uint8Array }) {}
  }
  class KMSClient {
    async send(command: unknown) {
      if (command instanceof GetPublicKeyCommand) {
        return {
          PublicKey: kms.spki,
          KeySpec: kms.keySpec,
          KeyUsage: kms.keyUsage,
          SigningAlgorithms: kms.signingAlgorithms,
        }
      }
      if (command instanceof SignCommand) {
        return { Signature: kms.signDigest!(command.input.Message) }
      }
      throw new Error("unexpected KMS command")
    }
  }
  return { KMSClient, GetPublicKeyCommand, SignCommand }
})

import { createKmsAccount } from "@obsidion/service-runtime/signers/kmsAccount"
import { OperatorSigner } from "../../src/signers/OperatorSigner.js"

// Standard secp256k1 SubjectPublicKeyInfo DER prefix (the verifier reads the
// trailing 04||X||Y, but a realistic SPKI exercises the real extraction).
const SPKI_PREFIX = Buffer.from("3056301006072a8648ce3d020106052b8104000a034200", "hex")
const PRIV = Uint8Array.from(Buffer.from("11".repeat(32), "hex"))
const WRONG_PRIV = Uint8Array.from(Buffer.from("22".repeat(32), "hex"))
const N = secp256k1.CURVE.n

/** Minimal DER encoder for (r, s) — lets us force a high-s value KMS could return. */
function derEncode(r: bigint, s: bigint): Uint8Array {
  const enc = (x: bigint): Buffer => {
    let b = Buffer.from(x.toString(16).padStart(64, "0"), "hex")
    let i = 0
    while (i < b.length - 1 && b[i] === 0) i++
    b = b.subarray(i)
    if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0x00]), b])
    return b
  }
  const rb = enc(r)
  const sb = enc(s)
  const body = Buffer.concat([
    Buffer.from([0x02, rb.length]),
    rb,
    Buffer.from([0x02, sb.length]),
    sb,
  ])
  return Buffer.concat([Buffer.from([0x30, body.length]), body])
}

function signWith(priv: Uint8Array, highS: boolean): (digest: Uint8Array) => Uint8Array {
  return (digest) => {
    const sig = secp256k1.sign(digest, priv) // low-s by default
    return derEncode(sig.r, highS ? N - sig.s : sig.s)
  }
}

let expectedAddress: string

beforeAll(() => {
  const pub = secp256k1.getPublicKey(PRIV, false) // 65-byte uncompressed 04||X||Y
  kms.spki = Buffer.concat([SPKI_PREFIX, Buffer.from(pub)])
  expectedAddress = ("0x" + keccak256(toHex(Buffer.from(pub).subarray(1))).slice(-40)).toLowerCase()
})

beforeEach(() => {
  kms.keySpec = "ECC_SECG_P256K1"
  kms.keyUsage = "SIGN_VERIFY"
  kms.signingAlgorithms = ["ECDSA_SHA_256"]
  kms.signDigest = signWith(PRIV, false)
})

describe("createKmsAccount", () => {
  it("derives the address and produces a recoverable message signature", async () => {
    const account = await createKmsAccount({ keyArn: "arn:test" })
    expect(account.address.toLowerCase()).toBe(expectedAddress)

    const sig = await account.signMessage({ message: "hello kms" })
    const recovered = await recoverMessageAddress({ message: "hello kms", signature: sig })
    expect(recovered.toLowerCase()).toBe(expectedAddress)
  })

  it("normalizes a high-s KMS signature to low-s and still recovers", async () => {
    kms.signDigest = signWith(PRIV, true) // KMS returns the high-s half
    const account = await createKmsAccount({ keyArn: "arn:test" })
    const sig = await account.signMessage({ message: "high-s" })

    const recovered = await recoverMessageAddress({ message: "high-s", signature: sig })
    expect(recovered.toLowerCase()).toBe(expectedAddress)
    // the emitted signature must carry the canonical low-s half
    const s = BigInt("0x" + sig.slice(66, 130))
    expect(s <= N / 2n).toBe(true)
  })

  it("signs a transaction whose recovered sender is the derived address", async () => {
    const account = await createKmsAccount({ keyArn: "arn:test" })
    const tx: TransactionSerializable = {
      type: "eip1559",
      chainId: 31337,
      nonce: 0,
      to: ("0x" + "33".repeat(20)) as `0x${string}`,
      value: 1n,
      gas: 21000n,
      maxFeePerGas: 1000000000n,
      maxPriorityFeePerGas: 1000000000n,
    }
    const signed = await account.signTransaction(tx)
    const sender = await recoverTransactionAddress({
      serializedTransaction: signed as `0x02${string}`,
    })
    expect(sender.toLowerCase()).toBe(expectedAddress)
  })

  it("rejects a non-secp256k1 KMS key at construction", async () => {
    kms.keySpec = "ECC_NIST_P256"
    await expect(createKmsAccount({ keyArn: "arn:test" })).rejects.toThrow(/ECC_SECG_P256K1/)
  })

  it("rejects a KMS key whose usage is not SIGN_VERIFY", async () => {
    kms.keyUsage = "ENCRYPT_DECRYPT"
    await expect(createKmsAccount({ keyArn: "arn:test" })).rejects.toThrow(/SIGN_VERIFY/)
  })

  it("rejects a key that doesn't advertise ECDSA_SHA_256", async () => {
    kms.signingAlgorithms = ["ECDSA_SHA_384"]
    await expect(createKmsAccount({ keyArn: "arn:test" })).rejects.toThrow(/ECDSA_SHA_256/)
  })

  it("throws when the signature recovers to neither v=27 nor v=28 (key mismatch)", async () => {
    kms.signDigest = signWith(WRONG_PRIV, false) // signs with a different key than GetPublicKey returned
    const account = await createKmsAccount({ keyArn: "arn:test" })
    await expect(account.signMessage({ message: "mismatch" })).rejects.toThrow(/recovery failed/)
  })
})

describe("OperatorSigner via KMS", () => {
  it("builds a KMS-backed signer that signs messages and typed data through KMS", async () => {
    const signer = await OperatorSigner.fromKeyMaterial({
      label: "domainOwner",
      kmsKeyArn: "arn:test",
    })
    expect(signer.address.toLowerCase()).toBe(expectedAddress)

    const raw = ("0x" + "ab".repeat(32)) as `0x${string}`
    const msgSig = await signer.signMessage(raw)
    const msgRecovered = await recoverMessageAddress({ message: { raw }, signature: msgSig })
    expect(msgRecovered.toLowerCase()).toBe(expectedAddress)

    const typedData = {
      domain: {
        name: "Acct",
        version: "1",
        chainId: 31337,
        verifyingContract: ("0x" + "11".repeat(20)) as `0x${string}`,
      },
      types: { Claim: [{ name: "x", type: "uint256" }] },
      primaryType: "Claim" as const,
      message: { x: 42n },
    }
    const tdSig = await signer.signTypedData(typedData)
    const tdRecovered = await recoverTypedDataAddress({ ...typedData, signature: tdSig })
    expect(tdRecovered.toLowerCase()).toBe(expectedAddress)
  })

  it("still accepts a raw private key (now awaited)", async () => {
    const signer = await OperatorSigner.fromKeyMaterial({
      label: "test",
      privateKey: ("0x" + "11".repeat(32)) as `0x${string}`,
    })
    expect(signer.address).toMatch(/^0x[0-9a-fA-F]{40}$/)
  })
})
