/** Which withdrawal record is this browser's own cash-out of a link. */
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "@obsidion/front-core/headless"
import {
  claimReceiptChain,
  selectLinkWithdrawal,
  withdrawalDestination,
} from "../../src/paylink/linkWithdrawal"

const rec = (extra: Partial<WithdrawalRecord>) =>
  ({ paylinkId: "link", phase: "done", ...extra } as WithdrawalRecord)

describe("selectLinkWithdrawal", () => {
  it("finds the cash-out of the link", () => {
    const own = rec({ phase: "submitting" })
    expect(selectLinkWithdrawal([rec({ paylinkId: "other" }), own], "link")).toBe(own)
  })

  it.each<[string, Partial<WithdrawalRecord>]>([
    ["a failed cash-out, which leaves the link to claim again", { phase: "failed" }],
    ["a registration burn the link paid", { intent: "registration" }],
    ["another link's cash-out", { paylinkId: "other" }],
    ["a withdrawal of no link", { paylinkId: undefined }],
  ])("skips %s", (_, extra) => {
    expect(selectLinkWithdrawal([rec(extra)], "link")).toBeUndefined()
  })
})

describe("withdrawalDestination", () => {
  const bridgeOut = { chainId: 8453, chainName: "Base" } as WithdrawalRecord["bridgeOut"]

  it("is the recipient on the bridge-out's destination chain", () => {
    expect(withdrawalDestination(rec({ recipient: "0xr", bridgeOut }))).toEqual({
      recipient: "0xr",
      bridgeOut,
    })
  })

  it("is the L1 recovery target once a cash-out is recovered", () => {
    expect(
      withdrawalDestination(
        rec({ phase: "recovered", recipient: "0xr", recoveryTarget: "0xt", bridgeOut }),
      ),
    ).toEqual({ recipient: "0xt" })
  })
})

describe("claimReceiptChain", () => {
  const bridgeOut = {
    chainId: 8453,
    chainName: "Base",
    fillTxHash: "0xfill",
  } as unknown as WithdrawalRecord["bridgeOut"]
  const hashes = { l1TxHash: "0xl1", recoveryTxHash: "0xrec", finalizeTxHash: "0xown" } as const

  it.each([
    ["a filled bridge-out", { phase: "done", bridgeOut, ...hashes }, bridgeOut, "0xfill"],
    ["a release", { phase: "done", ...hashes }, undefined, "0xl1"],
    [
      "a release only this browser sent",
      { phase: "done", finalizeTxHash: "0xown" },
      undefined,
      "0xown",
    ],
    ["a recovery", { phase: "recovered", ...hashes }, undefined, "0xrec"],
    ["an unhashed refund", { phase: "recovered", l1TxHash: "0xl1" }, undefined, "0xl1"],
  ] as const)("names where %s left the funds, and its transaction", (_, extra, chain, hash) => {
    const receipt = claimReceiptChain(rec(extra))
    expect(receipt.fundsOn).toBe(chain)
    expect(receipt.txHash).toBe(hash)
    expect(receipt.fillOn).toBe(hash === "0xfill" ? bridgeOut : undefined)
  })
})
