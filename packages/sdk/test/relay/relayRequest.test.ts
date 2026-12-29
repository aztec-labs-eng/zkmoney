import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { describe, expect, it } from "vitest"
import { encodeFunctionData, parseAbi, type Hex } from "viem"
import {
  RELAY_MAX_LIFETIME_S,
  buildRelayParams,
  identifyRelayRequest,
  relayDeadline,
  type RelayRequestOptions,
} from "../../src/relay/relayRequest.js"

const APP = AztecAddress.fromNumberUnsafe(0xf9c)
const TARGET = "0x00000000000000000000000000000000000000bb"
const ARG = `0x${"11".repeat(32)}` as Hex
const SWEEP = {
  to: TARGET,
  data: encodeFunctionData({
    abi: parseAbi(["function sweep(bytes32 id)"]),
    functionName: "sweep",
    args: [ARG],
  }),
} as const

const SALT = `0x${"00".repeat(31)}01` as Hex

const OPTS: RelayRequestOptions = {
  gasLimit: 100_000n,
  price: { maxAztecPerGas: 7n, maxPriorityAztecPerGas: 3n, relayTip: 500n },
  deadline: 1_800_000_000n,
  salt: SALT,
}

describe("relayDeadline", () => {
  it("stays within the lifetime from an anchor block that trails the chain by ten minutes", () => {
    const chainNow = 1_800_000_000n
    const anchor = chainNow - 600n
    expect(relayDeadline(chainNow)).toBe(anchor + RELAY_MAX_LIFETIME_S)
    expect(relayDeadline(chainNow, 3_600n)).toBe(anchor + 3_600n)
  })
})

describe("buildRelayParams", () => {
  it("splits the call into its selector and its arguments, with no tip or precondition by default", () => {
    expect(buildRelayParams(SWEEP, OPTS)).toEqual({
      target: TARGET,
      selector: Number.parseInt(SWEEP.data.slice(2, 10), 16),
      args: ARG,
      preconditionMessage: undefined,
      preconditionMessageTx: undefined,
      gasLimit: 100_000n,
      maxAztecPerGas: 7n,
      maxPriorityAztecPerGas: 3n,
      relayTip: 500n,
      deadline: 1_800_000_000n,
      latencyTip: 0n,
      latencyDeadline: 0n,
      salt: SALT,
    })
  })

  it("carries a latency tip and a precondition message with the tx that sent it", () => {
    const tx = TxHash.random()
    const message = `0x${"22".repeat(32)}` as Hex
    const params = buildRelayParams(SWEEP, {
      ...OPTS,
      latency: { tip: 40n, deadline: 1_799_999_000n },
      precondition: { message, tx },
    })
    expect(params).toMatchObject({
      latencyTip: 40n,
      latencyDeadline: 1_799_999_000n,
      preconditionMessage: message,
      preconditionMessageTx: tx,
    })
  })

  it("salts two requests of one call apart", () => {
    const { salt: _, ...unsalted } = OPTS
    const first = buildRelayParams(SWEEP, unsalted)
    const second = buildRelayParams(SWEEP, unsalted)
    expect(first.salt).not.toBe(second.salt)
    expect(identifyRelayRequest(APP, first).requestId).not.toBe(
      identifyRelayRequest(APP, second).requestId,
    )
  })
})

describe("identifyRelayRequest", () => {
  const params = buildRelayParams(SWEEP, OPTS)

  it("names the paying app in the request, so another app's request has another id", () => {
    const mine = identifyRelayRequest(APP, params)
    const theirs = identifyRelayRequest(AztecAddress.fromNumberUnsafe(0xbad), params)
    expect(mine.request.app).toBe(APP.toString())
    expect(mine.request.argsLen).toBe(32)
    expect(theirs.requestId).not.toBe(mine.requestId)
  })

  it("costs at most the call's gas and its overhead at the price cap, plus the tips", () => {
    const { maxCost } = identifyRelayRequest(APP, params)
    const withTips = identifyRelayRequest(APP, {
      ...params,
      relayTip: params.relayTip + 11n,
      latencyTip: 13n,
      latencyDeadline: params.deadline,
    })
    // More than the call's own gas: the relayer's transaction has an overhead.
    expect(maxCost).toBeGreaterThan(OPTS.gasLimit * 7n + 500n)
    expect(maxCost).toBeLessThan(2n * OPTS.gasLimit * 7n + 500n)
    expect(withTips.maxCost).toBe(maxCost + 11n + 13n)
  })
})
