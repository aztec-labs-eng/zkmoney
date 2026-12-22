import { describe, it, expect } from "vitest"
import { inspect } from "node:util"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { GasSettings } from "@aztec-labs/stdlib/gas"
import { PasswordFPCPaymentMethod } from "../../../src/feePaymentMethod/passwordFpc/password_fpc_payment_method.js"

const SECRET = "s3cr3t-Passw0rd-never-leak-x12y"
const FPC = AztecAddress.fromBigIntUnsafe(0x1234n)

describe("PasswordFPCPaymentMethod — no password leakage (R3a)", () => {
  const method = new PasswordFPCPaymentMethod(SECRET, FPC, GasSettings.empty())

  it("JSON.stringify does not contain the password (standalone or nested in sendOptions)", () => {
    expect(JSON.stringify(method)).not.toContain(SECRET)
    expect(JSON.stringify({ from: FPC.toString(), fee: { paymentMethod: method } })).not.toContain(
      SECRET,
    )
  })

  it("util.inspect (what console.log uses) does not contain the password", () => {
    expect(inspect(method, { depth: 6 })).not.toContain(SECRET)
  })

  it("encodes the password as 31 char-code fields, never the raw string", async () => {
    const payload = await method.getExecutionPayload()
    const args = payload.calls[0]!.args
    expect(args).toHaveLength(33)
    expect(args.map((a) => a.toString()).join(",")).not.toContain(SECRET)
  })
})
