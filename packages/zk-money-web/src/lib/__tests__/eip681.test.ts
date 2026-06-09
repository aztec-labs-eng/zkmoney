import { describe, it, expect } from "vitest"
import { buildErc20TransferUriWithoutAmount } from "../eip681"

const TOKEN = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const
const TO = "0x2222222222222222222222222222222222222222" as const

describe("buildErc20TransferUriWithoutAmount", () => {
  it("builds the exact EIP-681 transfer URI with no uint256", () => {
    expect(buildErc20TransferUriWithoutAmount({ token: TOKEN, chainId: 1, to: TO })).toBe(
      `ethereum:${TOKEN}@1/transfer?address=${TO}`,
    )
  })

  it("parameterizes the chainId (not hardcoded @1)", () => {
    const uri = buildErc20TransferUriWithoutAmount({ token: TOKEN, chainId: 11155111, to: TO })
    expect(uri).toContain("@11155111/")
    expect(uri).not.toContain("uint256")
  })
})
