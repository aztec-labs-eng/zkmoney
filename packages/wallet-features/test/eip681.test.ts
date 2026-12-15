import { describe, expect, it } from "vitest"
import {
  buildErc20TransferUri,
  buildErc20TransferUriWithoutAmount,
  buildEthTransferUriWithoutAmount,
} from "../src/eip681"

const TOKEN = `0x${"22".repeat(20)}` as const
const SIPA = `0x${"aa".repeat(20)}` as const

describe("eip681", () => {
  it("formats transfer URIs", () => {
    expect(buildErc20TransferUri({ token: TOKEN, chainId: 1, to: SIPA, rawAmount: 42n })).toBe(
      `ethereum:${TOKEN}@1/transfer?address=${SIPA}&uint256=42`,
    )
    expect(buildErc20TransferUriWithoutAmount({ token: TOKEN, chainId: 1, to: SIPA })).toBe(
      `ethereum:${TOKEN}@1/transfer?address=${SIPA}`,
    )
    expect(buildEthTransferUriWithoutAmount({ chainId: 1, to: SIPA })).toBe(`ethereum:${SIPA}@1`)
  })
})
