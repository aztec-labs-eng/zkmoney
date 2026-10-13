import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { SIGNER_OP_ADD, SIGNER_OP_REMOVE, signerChangeHash } from "./signerChange.js"

// The vectors pinned in `contracts/libs/revocable-signers/src/test.nr`.
const KEY = new Fr(0x1234n)

describe("signerChangeHash", () => {
  it("equals the Noir hash for ADD", async () => {
    expect((await signerChangeHash(SIGNER_OP_ADD, KEY)).toString()).toBe(
      "0x179651857bf006ce08aafbbe80a41cfdcc17757734d65ffd38866f7cfd0d4022",
    )
  })

  it("equals the Noir hash for REMOVE", async () => {
    expect((await signerChangeHash(SIGNER_OP_REMOVE, KEY)).toString()).toBe(
      "0x20d29f8b8378ae66adb671f54dcdd4ff1e0024647ef485a72197231c9315b89b",
    )
  })
})
