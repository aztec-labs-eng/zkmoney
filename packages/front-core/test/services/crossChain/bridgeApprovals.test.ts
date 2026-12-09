/**
 * A bridge's approvals re-granted for a send: each grants the allowance asked, a reset to zero stays
 * one, and anything but an approval is refused.
 */
import { describe, expect, it } from "vitest"
import {
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  type Address,
  type Hex,
} from "viem"
import { approvalsUpTo } from "../../../src/core/services/crossChain/bridgeApprovals"

const TOKEN = `0x${"c1".repeat(20)}` as Address
const SPENDER = `0x${"b5".repeat(20)}` as Address
const approve = (amount: bigint) =>
  encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SPENDER, amount] })
const tx = (data: Hex) => ({ chainId: 8453, to: TOKEN, data })
const granted = (data: Hex) => decodeFunctionData({ abi: erc20Abi, data }).args

describe("approvalsUpTo", () => {
  it("grants the allowance to the same spender, and leaves the bridge call out", () => {
    const quote = { txs: [tx(approve(1_036_094n)), tx("0xb0")] }
    const approvals = approvalsUpTo(quote, 1_046_454n)
    expect(approvals).toHaveLength(1)
    expect(approvals[0]!.to).toBe(TOKEN)
    expect(granted(approvals[0]!.data)).toEqual([getAddress(SPENDER), 1_046_454n])
  })

  it("keeps a reset to zero ahead of the approval", () => {
    const quote = { txs: [tx(approve(0n)), tx(approve(5n)), tx("0xb0")] }
    expect(approvalsUpTo(quote, 9n).map((a) => granted(a.data)[1])).toEqual([0n, 9n])
  })

  it("refuses a call that is not an approval", () => {
    const transfer = encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: [SPENDER, 5n],
    })
    expect(() => approvalsUpTo({ txs: [tx(transfer), tx("0xb0")] }, 9n)).toThrow(/transfer/)
  })
})
