import { readFileSync } from "node:fs"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { type Address, type Hex, hexToBytes } from "viem"
import { describe, expect, it } from "vitest"

import {
  BROWSER_MLKEM1024_P384,
  NATIVE_MLKEM1024_P384,
  type ResolverSharedSecretContext,
  deriveSharedSecretSalt,
  deriveSharedSecretCommitment,
  importOperatorPrivateKey,
  openResolverSharedSecret,
  sealResolverSharedSecret,
} from "./resolver_shared_secret.js"

// Written once by sealing with this module, so it pins the derivations and the handover layout.
const vectors = JSON.parse(
  readFileSync(new URL("../test/fixtures/resolver_shared_secret.json", import.meta.url), "utf8"),
) as {
  operatorPrivateKey: Hex
  operatorPublicKey: Hex
  context: { chainId: string; registry: Address; account: Address; operator: Address }
  sharedSecret: Hex
  handover: Hex
  commitments: { account: Address; commitment: Hex }[]
  salts: { account: Address; day: number; nonce: number; salt: Hex }[]
}

const context: ResolverSharedSecretContext = {
  ...vectors.context,
  chainId: BigInt(vectors.context.chainId),
}
const sharedSecret = Fr.fromHexString(vectors.sharedSecret)
const operatorKey = hexToBytes(vectors.operatorPublicKey)
const kems = [
  ["native", NATIVE_MLKEM1024_P384],
  ["browser", BROWSER_MLKEM1024_P384],
] as const

describe("resolver shared secret derivations", () => {
  it.each(vectors.commitments)(
    "commits to the shared secret for $account",
    async ({ account, commitment }) => {
      expect((await deriveSharedSecretCommitment(sharedSecret, account)).toString()).toBe(
        commitment,
      )
    },
  )

  it.each(vectors.salts)("derives the salt for day $day, nonce $nonce of $account", async (s) => {
    expect((await deriveSharedSecretSalt(sharedSecret, s.account, s.day, s.nonce)).toString()).toBe(
      s.salt,
    )
  })

  it.each([
    [0, -1],
    [0, 1_000_000],
    [2 ** 32, 0],
    [1.5, 0],
  ])("refuses day %s with nonce %s", async (day, nonce) => {
    await expect(
      deriveSharedSecretSalt(sharedSecret, context.account, day, nonce),
    ).rejects.toThrow()
  })
})

describe("resolver shared secret handover", () => {
  it.each(kems)("opens the pinned handover with the %s KEM", async (_, kem) => {
    const key = await importOperatorPrivateKey(hexToBytes(vectors.operatorPrivateKey), kem)
    expect((await openResolverSharedSecret(key, vectors.handover, context, kem)).toString()).toBe(
      vectors.sharedSecret,
    )
  })

  it.each(kems)("opens a fresh browser seal with the %s KEM", async (_, kem) => {
    const handover = await sealResolverSharedSecret(operatorKey, sharedSecret, context)
    expect(handover).not.toBe(vectors.handover)
    const key = await importOperatorPrivateKey(hexToBytes(vectors.operatorPrivateKey), kem)
    expect((await openResolverSharedSecret(key, handover, context, kem)).toString()).toBe(
      vectors.sharedSecret,
    )
  })

  it.each([
    ["chainId", 1n],
    ["registry", "0x00000000000000000000000000000000000b0b00"],
    ["account", "0x3333333333333333333333333333333333333333"],
    ["operator", "0x4444444444444444444444444444444444444444"],
  ] as const)("refuses to open under another %s", async (field, value) => {
    const key = await importOperatorPrivateKey(hexToBytes(vectors.operatorPrivateKey))
    await expect(
      openResolverSharedSecret(key, vectors.handover, { ...context, [field]: value }),
    ).rejects.toThrow()
  })

  it("refuses a handover of another length or version", async () => {
    const key = await importOperatorPrivateKey(hexToBytes(vectors.operatorPrivateKey))
    const bytes = hexToBytes(vectors.handover)
    await expect(openResolverSharedSecret(key, bytes.subarray(1), context)).rejects.toThrow(
      /1714 bytes/,
    )
    const versioned = Uint8Array.from(bytes)
    versioned[0] = 2
    await expect(openResolverSharedSecret(key, versioned, context)).rejects.toThrow(/version 2/)
  })

  it("refuses an operator key or private key of another size", async () => {
    await expect(
      sealResolverSharedSecret(operatorKey.subarray(1), sharedSecret, context),
    ).rejects.toThrow(/1665 bytes/)
    await expect(importOperatorPrivateKey(new Uint8Array(31))).rejects.toThrow(/32 bytes/)
  })
})
