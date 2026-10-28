import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"

import { BootstrapKeyCredential } from "../../src/gating/bootstrapKeyCredential.js"

function clientDataHash(preimage: string): Buffer {
  return createHash("sha256").update(preimage).digest()
}

function req(headers: Record<string, string>) {
  return { header: (name: string) => headers[name.toLowerCase()] } as never
}

describe("BootstrapKeyCredential", () => {
  it("throws when the header is missing", async () => {
    const credential = new BootstrapKeyCredential()
    await expect(credential.verifyAndConsume(req({}), clientDataHash("x"))).rejects.toThrow(
      /missing bootstrap-key credentials/,
    )
  })
})
