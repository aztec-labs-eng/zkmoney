import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { Point } from "@aztec/foundation/curves/grumpkin"
import { paylinkIdentity } from "../../src/core/services/paylink/paylinkIdentity"

const params = {
  paylinkType: "paylinkEmail",
  initHash: Fr.ZERO,
  secret: new Fr(1),
  taggingPublicKey: Point.INFINITY,
}
describe("paylink recovery identity", () => {
  it("distinguishes initializerless escrows and flavors without exposing the secret", () => {
    const id = paylinkIdentity(params)
    expect(id).not.toBe(paylinkIdentity({ ...params, secret: new Fr(2) }))
    expect(id).not.toBe(paylinkIdentity({ ...params, paylinkType: "paylinkDirect" }))
    expect(id).not.toContain(params.secret.toString())
  })
  it("ignores display hints and funding metadata when a link is reopened", () => {
    expect(paylinkIdentity({ ...params, email: "changed hint" } as typeof params)).toBe(
      paylinkIdentity(params),
    )
  })
})
