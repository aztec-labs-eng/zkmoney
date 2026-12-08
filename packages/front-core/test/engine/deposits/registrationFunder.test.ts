/**
 * Who paid a registration: the sender of the first transfer into its address, unless a bridge's
 * relayer sent it as a fill. Then the bridge-in that filled it names the depositor.
 */
import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import { registrationFunder } from "../../../src/engine/deposits/depositFunding"
import type { SipaDeposit } from "../../../src/engine/deposits/sipaDeposits"

const RELAYER = `0x${"ee".repeat(20)}`
const DEPOSITOR = `0x${"a1".repeat(20)}`
const FILL = `0x${"f1".repeat(32)}` as Hex

const address = (over: Partial<SipaDeposit> = {}) =>
  ({ intent: "registration", fundingTxHash: FILL, ...over } as SipaDeposit)
const bridgeIns = [
  { fillTxHash: `0x${"f0".repeat(32)}` as Hex, depositor: `0x${"b0".repeat(20)}` },
  { fillTxHash: FILL.toUpperCase() as Hex, depositor: DEPOSITOR },
]

describe("registrationFunder", () => {
  it.each([
    ["a fill, by the bridge-in that filled it", address({ funding: "bridge" }), true, DEPOSITOR],
    ["a transfer, by its sender", address({ funding: "plain" }), true, RELAYER],
    ["nobody while the funding is unread", address(), true, undefined],
    ["nobody before its address is on the rail", undefined, true, undefined],
    ["the sender where nothing reads fills", address(), false, RELAYER],
    [
      "nobody for a fill no bridge-in here names",
      address({ funding: "bridge", fundingTxHash: `0x${"f2".repeat(32)}` }),
      true,
      undefined,
    ],
  ] as const)("names %s", (_, deposit, readsFills, funder) => {
    expect(registrationFunder(RELAYER, deposit, bridgeIns, readsFills)).toBe(funder)
  })
})
