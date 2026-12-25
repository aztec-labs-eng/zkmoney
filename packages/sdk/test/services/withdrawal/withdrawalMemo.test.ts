import { describe, expect, it } from "vitest"
import { getAddress, type Address, type Hex } from "viem"
import { SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import {
  WITHDRAWAL_MEMO_TAGS,
  decodeWithdrawalMemo,
  encodeWithdrawalMemo,
} from "../../../src/services/withdrawal/withdrawalMemo.js"
import { memoForEscrow } from "../../../src/services/withdrawal/withdrawEventSource.js"
import {
  BRIDGE,
  BRIDGE_ESCROW,
  PLAN,
  RECOVERY,
  SKY,
  SKY_ESCROW,
  SWAP,
} from "../../utils/escrowMemos.js"

const hex = (s: string) => [...Buffer.from(s.slice(2), "hex")]
const entry = (type: number, value: number[]) => [type, value.length, ...value]

/** The bytes `encodeWithdrawalMemo({ swap: SWAP })` lays out. */
function swapBytes(commitment = hex(SWAP.recoveryCommitment)): number[] {
  return [
    0x01,
    ...entry(0x01, [0]),
    ...entry(0x02, hex(SWAP.recipient)),
    ...entry(0x03, hex(SWAP.factory)),
    ...entry(0x04, commitment),
    ...entry(0x05, hex(`0x${SWAP.relayerTip.toString(16)}`)),
    ...entry(0x06, hex(SWAP.nonce)),
  ]
}

/** The bytes `encodeWithdrawalMemo({ sky: SKY })` lays out, with `route` as the route byte. */
function skyBytes(route: number = SKY.route): number[] {
  return [
    0x01,
    ...entry(0x09, [route]),
    ...entry(0x03, hex(SKY.factory)),
    ...entry(0x0a, hex(SKY.recipientCommitment)),
    ...entry(0x04, hex(SKY.recoveryCommitment)),
    ...entry(0x05, hex(`0x${SKY.relayerTip.toString(16).padStart(16, "0")}`)),
    ...entry(0x06, hex(SKY.nonce)),
  ]
}

/** The bytes `encodeWithdrawalMemo({ bridge: BRIDGE })` lays out. */
function bridgeBytes(): number[] {
  return [
    0x01,
    ...entry(0x0b, [1]),
    ...entry(0x0c, hex("0x2105")),
    ...entry(0x0d, [2]),
    ...entry(0x02, hex(BRIDGE.recipient)),
    ...entry(0x03, hex(BRIDGE.factory)),
    ...entry(0x0e, hex("0x03d090")),
    ...entry(0x0f, hex("0x05d75c80")),
    ...entry(0x04, hex(BRIDGE.recoveryCommitment)),
    ...entry(0x05, hex(`0x${BRIDGE.relayerTip.toString(16).padStart(16, "0")}`)),
    ...entry(0x06, hex(BRIDGE.nonce)),
  ]
}

const MOVE_NONCE = `0x${"aa".repeat(32)}` as Hex

/** The bytes `encodeWithdrawalMemo({ vaultMove: { nonce } })` lays out. */
function vaultMoveBytes(nonce: number[] = hex(MOVE_NONCE)): number[] {
  return [0x01, ...entry(0x10, nonce)]
}

const decode = (bytes: number[]) => decodeWithdrawalMemo(Buffer.from(bytes))

/** `bytes` without the entry of `type`. */
function withoutEntry(bytes: number[], type: number): number[] {
  for (let pos = 1; pos < bytes.length; pos += 2 + bytes[pos + 1]!) {
    if (bytes[pos] === type)
      return [...bytes.slice(0, pos), ...bytes.slice(pos + 2 + bytes[pos + 1]!)]
  }
  return bytes
}

describe("withdrawalMemo", () => {
  it("round-trips a swap, every route, laid out as TLV entries", () => {
    const memo = encodeWithdrawalMemo({ swap: SWAP })
    expect([...memo]).toEqual(swapBytes())
    expect(decodeWithdrawalMemo(memo)).toEqual({ swap: SWAP })
    for (const output of ["USDC", "USDT", "ETH"] as const) {
      const swap = { ...SWAP, output }
      expect(decodeWithdrawalMemo(encodeWithdrawalMemo({ swap }))).toEqual({ swap })
    }
  })

  it("round-trips the gas swap in its fewest bytes", () => {
    const swap = { ...SWAP, daiForGas: 15n * 10n ** 18n, minEthForGas: 4_000_000_000_000_000n }
    const memo = encodeWithdrawalMemo({ swap })
    expect([...memo]).toEqual([
      ...swapBytes(),
      ...entry(0x07, hex(`0x${swap.daiForGas.toString(16).padStart(16, "0")}`)),
      ...entry(0x08, hex(`0x${swap.minEthForGas.toString(16).padStart(14, "0")}`)),
    ])
    expect(decodeWithdrawalMemo(memo)).toEqual({ swap })
    const free = { ...SWAP, relayerTip: 0n }
    expect(decodeWithdrawalMemo(encodeWithdrawalMemo({ swap: free }))).toEqual({ swap: free })
  })

  it("round-trips a Sky move, either route", () => {
    const memo = encodeWithdrawalMemo({ sky: SKY })
    expect([...memo]).toEqual(skyBytes())
    expect(decodeWithdrawalMemo(memo)).toEqual({ sky: SKY })
    const stake = { ...SKY, route: SkyRoute.Stake }
    expect(decodeWithdrawalMemo(encodeWithdrawalMemo({ sky: stake }))).toEqual({ sky: stake })
  })

  it("round-trips a bridge-out", () => {
    const memo = encodeWithdrawalMemo({ bridge: BRIDGE })
    expect([...memo]).toEqual(bridgeBytes())
    expect(decodeWithdrawalMemo(memo)).toEqual({ bridge: BRIDGE })
  })

  it("decodes an empty or unversioned memo as nothing", () => {
    expect(decode([])).toEqual({})
    expect(decode([0x01])).toEqual({})
    expect(decode([0x02, ...swapBytes().slice(1)])).toEqual({})
  })

  it("decodes a swap only when every entry is present and well-formed", () => {
    for (const type of [0x01, 0x02, 0x03, 0x04, 0x05, 0x06]) {
      expect(decode(withoutEntry(swapBytes(), type))).toEqual({})
    }
    const badRoute = swapBytes()
    badRoute[3] = 9
    expect(decode(badRoute)).toEqual({})
    const zeroRecipient = swapBytes()
    zeroRecipient.fill(0, 6, 26)
    expect(decode(zeroRecipient)).toEqual({})
    expect(decode(swapBytes(Array(32).fill(0)))).toEqual({})
    expect(decode(swapBytes(hex(RECOVERY.account)))).toEqual({})
    expect(decode(swapBytes().slice(0, -1))).toEqual({})
  })

  it("skips an unknown entry type and keeps the first of a duplicate", () => {
    const bytes = [0x01, ...entry(0x7f, [0xaa, 0xbb]), ...swapBytes().slice(1), ...entry(0x01, [2])]
    expect(decode(bytes)).toEqual({ swap: SWAP })
  })

  it("ignores a gas entry of no bytes or more than a word", () => {
    for (const value of [[], Array(33).fill(1)]) {
      expect(decode([...swapBytes(), ...entry(0x07, value)])).toEqual({ swap: SWAP })
    }
  })

  it("decodes a Sky move only with a known route and every entry, and never beside a swap route", () => {
    expect(decode(skyBytes(7))).toEqual({})
    expect(decode(withoutEntry(skyBytes(), 0x0a))).toEqual({})
    expect(decode([...skyBytes(), ...entry(0x01, [0])])).toEqual({})
  })

  it("decodes a bridge-out only with a known provider and token, every entry, and no other kind", () => {
    for (const type of [0x02, 0x03, 0x04, 0x05, 0x06, 0x0c, 0x0d, 0x0e, 0x0f]) {
      expect(decode(withoutEntry(bridgeBytes(), type))).toEqual({})
    }
    const provider = bridgeBytes()
    provider[3] = 2
    expect(decode(provider)).toEqual({})
    const token = bridgeBytes()
    token[10] = 3
    expect(decode(token)).toEqual({})
    const zeroChain = bridgeBytes()
    zeroChain.fill(0, 6, 8)
    expect(decode(zeroChain)).toEqual({})
    expect(decode([...bridgeBytes(), ...entry(0x09, [SkyRoute.Stake])])).toEqual({})
  })

  it("round-trips a stablecoin payout's nonce, alone", () => {
    const nonce = `0x${"9a".repeat(32)}` as const
    expect(decodeWithdrawalMemo(encodeWithdrawalMemo({ stablecoin: { nonce } }))).toEqual({
      stablecoin: { nonce },
    })
    const both = Buffer.concat([
      encodeWithdrawalMemo({ stablecoin: { nonce } }),
      Buffer.from([0x10, 32]),
      Buffer.from(nonce.slice(2), "hex"),
    ])
    expect(decodeWithdrawalMemo(both)).toEqual({})
  })

  it("keeps the documented tag table, one tag per entry", () => {
    expect(WITHDRAWAL_MEMO_TAGS).toEqual({
      swapRoute: 0x01,
      swapRecipient: 0x02,
      escrowFactory: 0x03,
      recoveryCommitment: 0x04,
      relayerTip: 0x05,
      escrowNonce: 0x06,
      daiForGas: 0x07,
      minEthForGas: 0x08,
      skyRoute: 0x09,
      recipientCommitment: 0x0a,
      bridgeProvider: 0x0b,
      bridgeChain: 0x0c,
      bridgeToken: 0x0d,
      bridgeFee: 0x0e,
      bridgeMinReceived: 0x0f,
      vaultMoveNonce: 0x10,
      stablecoinNonce: 0x11,
    })
    const tags = Object.values(WITHDRAWAL_MEMO_TAGS)
    expect(new Set(tags).size).toBe(tags.length)
  })

  it("lays out a Sky move and a bridge-out in the bytes burns already carry", () => {
    const recoveryCommitment = `0x${"0c".repeat(32)}` as Hex
    expect(encodeWithdrawalMemo({ sky: { ...SKY, recoveryCommitment } }).toString("hex")).toBe(
      "010901010314fbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfb0a202c2c2c2c2c2c2c2c2c2c2c2c" +
        "2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c04200c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c" +
        "0c0c0c0c0c0c0c0c0c0c0c0c0c0c050829a2241af62c000006208888888888888888888888888888" +
        "888888888888888888888888888888888888",
    )
    expect(
      encodeWithdrawalMemo({ bridge: { ...BRIDGE, recoveryCommitment } }).toString("hex"),
    ).toBe(
      "010b01010c0221050d01020214b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b10314fcfcfcfcfc" +
        "fcfcfcfcfcfcfcfcfcfcfcfcfcfcfc0e0303d0900f0405d75c8004200c0c0c0c0c0c0c0c0c0c0c0c" +
        "0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c05081bc16d674ec8000006209999999999999999" +
        "999999999999999999999999999999999999999999999999",
    )
  })

  it("round-trips a vault move's nonce alone", () => {
    const memo = encodeWithdrawalMemo({ vaultMove: { nonce: MOVE_NONCE } })
    expect([...memo]).toEqual(vaultMoveBytes())
    expect(decodeWithdrawalMemo(memo)).toEqual({ vaultMove: { nonce: MOVE_NONCE } })
  })

  it("decodes a vault move nonce beside any other kind as nothing", () => {
    const nonce = entry(0x10, hex(MOVE_NONCE))
    for (const bytes of [swapBytes(), skyBytes(), bridgeBytes()]) {
      expect(decode([...bytes, ...nonce])).toEqual({})
    }
    for (const kind of [entry(0x01, [0]), entry(0x09, [SkyRoute.Stake]), entry(0x0b, [1])]) {
      expect(decode([...vaultMoveBytes(), ...kind])).toEqual({})
    }
  })

  it("decodes a vault move nonce beside a malformed kind entry as nothing", () => {
    for (const tag of [0x01, 0x09, 0x0b]) {
      for (const value of [[], [1, 2]]) {
        expect(decode([...vaultMoveBytes(), ...entry(tag, value)])).toEqual({})
        expect(decode([...entry(tag, value), ...vaultMoveBytes()])).toEqual({})
      }
    }
  })

  it("decodes a malformed vault move nonce as nothing, and keeps the first of two", () => {
    for (const nonce of [[], Array(31).fill(0xaa), Array(33).fill(0xaa)]) {
      expect(decode(vaultMoveBytes(nonce))).toEqual({})
    }
    expect(decode(vaultMoveBytes().slice(0, -1))).toEqual({})
    const twice = [...vaultMoveBytes(), ...entry(0x10, Array(32).fill(0xbb))]
    expect(decode(twice)).toEqual({ vaultMove: { nonce: MOVE_NONCE } })
    expect(() => encodeWithdrawalMemo({ vaultMove: { nonce: "0xaa" as Hex } })).toThrow(
      /vault move nonce/,
    )
  })

  it("refuses to encode a malformed value", () => {
    expect(() => encodeWithdrawalMemo({ swap: { ...SWAP, recipient: "0x12" as Address } })).toThrow(
      /recipient/,
    )
    expect(() => encodeWithdrawalMemo({ swap: { ...SWAP, nonce: "0x77" as Hex } })).toThrow(/nonce/)
    expect(() =>
      encodeWithdrawalMemo({ swap: { ...SWAP, recoveryCommitment: RECOVERY.account } }),
    ).toThrow(/recoveryCommitment/)
    expect(() => encodeWithdrawalMemo({ swap: { ...SWAP, relayerTip: -1n } })).toThrow(
      /out of range/,
    )
    expect(() => encodeWithdrawalMemo({ sky: { ...SKY, route: 7 as SkyRoute } })).toThrow(
      /Sky route/,
    )
    expect(() =>
      encodeWithdrawalMemo({ sky: { ...SKY, recipientCommitment: "0x2c" as Hex } }),
    ).toThrow(/recipientCommitment/)
  })
})

describe("memoForEscrow", () => {
  it.each([
    ["swap", { swap: SWAP }, PLAN.escrow],
    ["Sky move", { sky: SKY }, SKY_ESCROW],
    ["bridge-out", { bridge: BRIDGE }, BRIDGE_ESCROW],
  ])("keeps a %s whose args derive the escrow the burn paid", (_, memo, escrow) => {
    expect(memoForEscrow(memo, escrow)).toEqual(memo)
    expect(memoForEscrow(memo, escrow.toLowerCase() as Address)).toEqual(memo)
  })

  it.each([
    ["swap", { swap: { ...SWAP, recipient: RECOVERY.account } }, PLAN.escrow],
    ["swap", { swap: { ...SWAP, daiForGas: 1n } }, PLAN.escrow],
    ["swap", { swap: SWAP }, SWAP.factory],
    ["Sky move", { sky: { ...SKY, nonce: SWAP.nonce } }, SKY_ESCROW],
    ["Sky move", { sky: { ...SKY, route: SkyRoute.Stake } }, SKY_ESCROW],
    ["bridge-out", { bridge: { ...BRIDGE, minReceived: 1n, fee: 1n } }, BRIDGE_ESCROW],
    ["bridge-out", { bridge: { ...BRIDGE, chainId: 1 } }, BRIDGE_ESCROW],
    ["bridge-out", { bridge: { ...BRIDGE, token: "USDC" as const } }, BRIDGE_ESCROW],
    ["nothing", {}, PLAN.escrow],
  ])("drops a %s that does not", (_, memo, escrow) => {
    expect(memoForEscrow(memo, escrow)).toEqual({})
  })
})
