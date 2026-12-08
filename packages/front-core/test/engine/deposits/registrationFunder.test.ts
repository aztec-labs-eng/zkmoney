/**
 * Who paid a registration: a bridge-in from this wallet that pays its address, else the sender of the
 * first transfer into it, unless a bridge's relayer sent it as a fill. Then the bridge-in that filled
 * it names the depositor.
 */
import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import type { BridgeInRecord } from "../../../src/core/services/crossChain/types"
import { registrationFunder } from "../../../src/engine/deposits/depositFunding"
import type { SipaDeposit } from "../../../src/engine/deposits/sipaDeposits"

const ADDRESS = `0x${"5a".repeat(20)}`
const RELAYER = `0x${"ee".repeat(20)}`
const DEPOSITOR = `0x${"a1".repeat(20)}`
const FILL = `0x${"f1".repeat(32)}` as Hex

const address = (over: Partial<SipaDeposit> = {}) =>
  ({ intent: "registration", fundingTxHash: FILL, ...over } as SipaDeposit)
const bridgeIn = (over: Partial<BridgeInRecord>) =>
  ({ recipient: `0x${"c0".repeat(20)}`, status: "filled", ...over } as BridgeInRecord)
const filled = [
  bridgeIn({ fillTxHash: `0x${"f0".repeat(32)}` as Hex, depositor: `0x${"b0".repeat(20)}` }),
  bridgeIn({ fillTxHash: FILL.toUpperCase() as Hex, depositor: DEPOSITOR }),
]
const paying = [
  bridgeIn({ recipient: ADDRESS.toUpperCase(), status: "pending", depositor: DEPOSITOR }),
]

describe("registrationFunder", () => {
  it.each([
    [
      "a fill, by the bridge-in that filled it",
      address({ funding: "bridge" }),
      filled,
      true,
      DEPOSITOR,
    ],
    ["a transfer, by its sender", address({ funding: "plain" }), filled, true, RELAYER],
    ["nobody while the funding is unread", address(), filled, true, undefined],
    ["nobody before its address is on the rail", undefined, filled, true, undefined],
    ["the sender where nothing reads fills", address(), filled, false, RELAYER],
    ["this wallet's bridge-in where nothing reads fills", address(), paying, false, DEPOSITOR],
    ["this wallet's bridge-in while the funding is unread", address(), paying, true, DEPOSITOR],
    [
      "nobody for a fill no bridge-in here names",
      address({ funding: "bridge", fundingTxHash: `0x${"f2".repeat(32)}` }),
      filled,
      true,
      undefined,
    ],
  ] as const)("names %s", (_, deposit, bridgeIns, readsFills, funder) => {
    expect(registrationFunder(RELAYER, ADDRESS, deposit, bridgeIns, readsFills)).toBe(funder)
  })
})
