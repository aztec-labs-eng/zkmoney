import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Hex } from "viem"

import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"

const PRIVATE_KEY = `0x${"42".repeat(32)}` as Hex
const account = privateKeyToAccount(PRIVATE_KEY)

function clientDataHash(preimage: string): Buffer {
  return createHash("sha256").update(preimage).digest()
}

function req(headers: Record<string, string>) {
  return { header: (name: string) => headers[name.toLowerCase()] } as never
}

describe("BootstrapKeyCredential", () => {
  it("claims only when the bootstrap-signature header is present", () => {
    const credential = new BootstrapKeyCredential()
    expect(credential.claims(req({ [BOOTSTRAP_SIGNATURE_HEADER]: "0xsig" }))).toBe(true)
    expect(credential.claims(req({}))).toBe(false)
  })

  it("recovers the signer address as the subject", async () => {
    const hash = clientDataHash("preimage-a")
    const signature = await account.sign({ hash: `0x${hash.toString("hex")}` as Hex })
    const credential = new BootstrapKeyCredential()
    const { subject } = await credential.verifyAndConsume(
      req({ [BOOTSTRAP_SIGNATURE_HEADER]: signature }),
      hash,
    )
    expect(subject).toBe(account.address.toLowerCase())
  })

  it("recovers a DIFFERENT address for a signature bound to another operation", async () => {
    // No stored key or counter to check against, so a captured signature is only ever caught by
    // the gate's subject match — this proves recovery itself is preimage-bound.
    const signedHash = clientDataHash("preimage-a")
    const signature = await account.sign({ hash: `0x${signedHash.toString("hex")}` as Hex })
    const otherHash = clientDataHash("preimage-b")
    const credential = new BootstrapKeyCredential()
    const { subject } = await credential.verifyAndConsume(
      req({ [BOOTSTRAP_SIGNATURE_HEADER]: signature }),
      otherHash,
    )
    expect(subject).not.toBe(account.address.toLowerCase())
  })

  it("throws when the header is missing", async () => {
    const credential = new BootstrapKeyCredential()
    await expect(credential.verifyAndConsume(req({}), clientDataHash("x"))).rejects.toThrow(
      /missing bootstrap-key credentials/,
    )
  })

  it("throws on a malformed signature", async () => {
    const credential = new BootstrapKeyCredential()
    await expect(
      credential.verifyAndConsume(
        req({ [BOOTSTRAP_SIGNATURE_HEADER]: "0xnotasignature" }),
        clientDataHash("x"),
      ),
    ).rejects.toThrow()
  })
})
