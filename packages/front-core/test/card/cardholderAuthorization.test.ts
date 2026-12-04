/** The third guard of the sandbox caller: the wallet names its caller in a header only for a sandbox profile. */
import { describe, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { cardholderAuthorization } from "../../src/card/cardholderAuthorization"

const ACCOUNT = `0x${"ab".repeat(32)}`

describe("cardholderAuthorization", () => {
  it("names the caller in the sandbox header only for a sandbox profile", () => {
    expect(cardholderAuthorization(true, ACCOUNT)).toEqual({ Authorization: `Sandbox ${ACCOUNT}` })
    expect(cardholderAuthorization(false, ACCOUNT)).toEqual({})
  })

  it("refuses a sandbox call with no open account, instead of a call with no caller", () => {
    expect(() => cardholderAuthorization(true, undefined)).toThrow(WalletError)
  })
})
