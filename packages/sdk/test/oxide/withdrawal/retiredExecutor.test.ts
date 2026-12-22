import { describe, expect, it } from "vitest"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { concat, encodePacked, getAddress, type Address, type Hex } from "viem"
import {
  decodeRetiredPayload,
  readRetiredExecutor,
} from "../../../src/oxide/withdrawal/retiredExecutor.js"

const EXECUTOR = getAddress(`0x${"44".repeat(20)}`)
const PORTAL = getAddress(`0x${"55".repeat(20)}`)
const RECIPIENT = getAddress(`0x${"ab".repeat(20)}`)
const DAI = 10n ** 18n
const NO_MEMO = Buffer.alloc(0)

/** The bytes the stablecoin executor's `userPayload` held. */
function stablecoinPayload(route: number, daiForGas: bigint, minOut: bigint): Buffer {
  const packed = concat([
    encodePacked(["uint8", "address", "uint128", "uint128"], [route, RECIPIENT, daiForGas, minOut]),
    encodePacked(["bytes32", "uint128"], [`0x${"5c".repeat(32)}`, 3n * DAI]),
  ])
  return Buffer.from(packed.slice(2), "hex")
}

describe("readRetiredExecutor", () => {
  const client = (values: Record<string, Hex | bigint>) =>
    ({
      readContract: async (read: { address: Address; functionName: string }) => {
        const value = read.address === EXECUTOR ? values[read.functionName] : undefined
        if (value === undefined) throw new Error(`execution reverted: ${read.functionName}`)
        return value
      },
    } as unknown as Parameters<typeof readRetiredExecutor>[0])

  it("reads the portal it paid for and the fee it took", async () => {
    const l1 = client({ PORTAL: PORTAL.toLowerCase() as Hex, FEE: 7n })
    expect(await readRetiredExecutor(l1, EXECUTOR)).toEqual({
      address: EXECUTOR,
      portal: PORTAL,
      fee: 7n,
    })
  })

  it("fails when a term does not read, so a later scan reads the burn", async () => {
    await expect(readRetiredExecutor(client({ PORTAL }), EXECUTOR)).rejects.toThrow("reverted")
  })
})

describe("decodeRetiredPayload", () => {
  it("reads a plain payload's recipient and tip, and whether an escrow took it", () => {
    const recipient = EthAddress.fromString(RECIPIENT)
    const payload = encodePlainWithdrawalPayload({ recipient, relayerTip: 2n * DAI })
    const paid = { recipient: RECIPIENT, relayerTip: 2n * DAI }
    expect(decodeRetiredPayload(payload, NO_MEMO)).toEqual(paid)
    // A swap's memo names its escrow's route first.
    const escrow = Buffer.from([0x01, 0x01, 1, 0])
    expect(decodeRetiredPayload(payload, escrow)).toEqual({ ...paid, toEscrow: true })
  })

  it.each([
    ["USDC", 0, 0n, 98_000_000n],
    ["USDT", 1, 5n * DAI, 93_000_000n],
    ["DAI", 2, 5n * DAI, 0n],
  ] as const)("reads what a %s payload paid out", (output, route, daiForGas, minOut) => {
    expect(decodeRetiredPayload(stablecoinPayload(route, daiForGas, minOut), NO_MEMO)).toEqual({
      recipient: RECIPIENT,
      relayerTip: 3n * DAI,
      payout: { output, minOut, daiForGas },
    })
  })

  it("reads a DAI payload with no gas share as a plain withdrawal", () => {
    expect(decodeRetiredPayload(stablecoinPayload(2, 0n, 0n), NO_MEMO)).toEqual({
      recipient: RECIPIENT,
      relayerTip: 3n * DAI,
    })
  })

  it("refuses a route it does not know, and a payload of neither length", () => {
    expect(() => decodeRetiredPayload(stablecoinPayload(3, 0n, 0n), NO_MEMO)).toThrow("route 3")
    expect(() => decodeRetiredPayload(stablecoinPayload(0, 0n, 0n).subarray(1), NO_MEMO)).toThrow(
      "64 bytes",
    )
  })
})
