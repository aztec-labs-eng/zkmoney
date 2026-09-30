/**
 * The registration broadcast: one deploy-and-sweep operation per funding token the registration
 * screen offers, sent as a monitored operation whose hash reaches the record at submit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec/stdlib/tx"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import { TxInFlightError } from "@obsidion/front-core"
import type { Address } from "viem"
import { Network } from "@obsidion/core/constants"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

const MANIFEST_TOKEN = `0x${"d4".repeat(20)}` as Address
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7"

const TUPLE = {
  ensDomain: "zk.money",
  l2Broadcaster: `0x${"0b".repeat(32)}`,
  l2Token: `0x${"0c".repeat(32)}`,
  sipaFactory: `0x${"f0".repeat(20)}`,
  operationExecutor: `0x${"e0".repeat(20)}`,
  depositSubsidy: `0x${"5b".repeat(20)}`,
  token: MANIFEST_TOKEN,
}

const { buildSipaSweepBroadcasts, sendTx } = vi.hoisted(() => ({
  buildSipaSweepBroadcasts: vi.fn(),
  sendTx: vi.fn(),
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  buildSipaSweepBroadcasts,
  buildClaimSponsorPayload: async () => ({}),
  claimFpcSponsoredFee: () => ({}),
  encodeRegistrationProofs: () => "0x",
  BroadcasterContract: { at: () => ({}) },
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  canonicalGenerationStack: () => "v5",
  composeWireNameHash: () => `0x${"aa".repeat(32)}`,
  NameClaimStore: { get: () => ({ put: async () => {} }) },
}))
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => TUPLE,
}))
vi.mock("../src/config/classArtifacts", () => ({
  getWebBroadcasterArtifact: async () => ({}),
  getWebOxideToken: async () => ({}),
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({
    fpcAddress: AztecAddress.ZERO,
    fpcArtifact: {},
    railId: 0,
    policy: {},
    subscribe: undefined,
  }),
}))

import { createWebRegistrationBroadcaster } from "../src/features/onboarding/webRegistrationBroadcast"
import { getOperationStore } from "../src/features/operations/operations"

const PAYLOAD = {
  sipaAddress: `0x${"9f".repeat(20)}`,
  recipient: `0x${"01".repeat(32)}`,
  sharedSecretSalt: "0x02",
  sipaArgs: { resweepable: false, intentHash: `0x${"33".repeat(32)}` },
  registrationData: "0x",
  consentSig: "0x",
  bootstrap: `0x${"44".repeat(20)}`,
  domainAuth: { nonce: 1n, deadline: 2n, signature: "0x" },
  signedTerms: { fee: 0n, minDeposit: 0n, nonce: 0n, deadline: 0n, signature: "0x" },
  r1Install: {},
}

const getTxReceipt = vi.fn()

function broadcasterFor(network: Network) {
  return createWebRegistrationBroadcaster({
    wallet: {
      pxe: { registerContractClass: async () => {}, registerContract: async () => {} },
      node: { getContract: async () => ({}), getTxReceipt },
      sendTx,
    } as never,
    account: { getAddress: () => AztecAddress.fromStringUnsafe(`0x${"07".repeat(32)}`) } as never,
    contractService: {} as never,
    config: { network, l1ChainId: network === Network.MAINNET ? 1 : 31337 } as never,
    handle: "alice",
  })
}

async function broadcastTokens(network: Network): Promise<string[]> {
  await broadcasterFor(network)(PAYLOAD as never)
  expect(buildSipaSweepBroadcasts).toHaveBeenCalledTimes(1)
  const [, , params] = buildSipaSweepBroadcasts.mock.calls[0]
  return (params.tokens as string[]).map((token) => token.toLowerCase())
}

describe("createWebRegistrationBroadcaster funding tokens", () => {
  beforeEach(() => {
    buildSipaSweepBroadcasts.mockReset().mockReturnValue([])
    sendTx.mockReset()
  })

  it("broadcasts a sweep for DAI, USDC and USDT on mainnet", async () => {
    expect(await broadcastTokens(Network.MAINNET)).toEqual(
      [MANIFEST_TOKEN, USDC, USDT].map((token) => token.toLowerCase()),
    )
    expect(sendTx).toHaveBeenCalledTimes(1)
  })

  it("broadcasts a sweep for the manifest token only on other networks", async () => {
    expect(await broadcastTokens(Network.SANDBOX)).toEqual([MANIFEST_TOKEN.toLowerCase()])
  })
})

describe("createWebRegistrationBroadcaster submission", () => {
  const hash = `0x${"11".repeat(32)}`
  /** The wallet's submit boundary: the hash is announced under the caller's operation. */
  const submits = (after?: () => never) =>
    sendTx.mockImplementation(async (_payload: unknown, opts: { operationId: string }) => {
      provingProgress.emitStageStart(ProvingStage.Mining, opts.operationId, hash)
      after?.()
    })

  beforeEach(() => {
    buildSipaSweepBroadcasts.mockReset().mockReturnValue([])
    sendTx.mockReset()
    getTxReceipt.mockReset()
  })

  it("stamps the hash and its operation on the record, and settles the operation", async () => {
    submits()
    const onSubmitted = vi.fn(async () => {})
    await broadcasterFor(Network.SANDBOX)(PAYLOAD as never, onSubmitted)
    expect(onSubmitted).toHaveBeenCalledWith(hash, expect.stringMatching(/^registration_/))
    const [, operationId] = onSubmitted.mock.calls[0] as unknown as [string, string]
    expect(getOperationStore().get(operationId)).toMatchObject({
      flow: "registration",
      state: "settled",
      txHash: hash,
    })
  })

  it("sends a dropped broadcast again, and settles on the one that lands", async () => {
    const resent = `0x${"22".repeat(32)}`
    let sends = 0
    const statesAtResend: (string | undefined)[] = []
    sendTx.mockImplementation(async (_payload: unknown, opts: { operationId: string }) => {
      // The re-send proves before its hash exists: leaving must warn again.
      if (sends) statesAtResend.push(getOperationStore().get(opts.operationId)?.state)
      provingProgress.emitStageStart(ProvingStage.Mining, opts.operationId, sends ? resent : hash)
      if (sends++ === 0) throw new Error("tx dropped")
    })
    getTxReceipt.mockResolvedValue({ status: TxStatus.DROPPED })
    const onSubmitted = vi.fn(async (_txHash: string, _operationId: string) => {})
    await broadcasterFor(Network.SANDBOX)(PAYLOAD as never, onSubmitted)
    expect(sendTx).toHaveBeenCalledTimes(2)
    const [, operationId] = onSubmitted.mock.calls[0]
    expect(onSubmitted.mock.calls.map(([h]) => h)).toEqual([hash, resent])
    expect(statesAtResend).toEqual(["local"])
    expect(getOperationStore().get(operationId)).toMatchObject({ state: "settled", txHash: resent })
  })

  it("leaves a submitted broadcast whose outcome is unknown to the monitor", async () => {
    submits(() => {
      throw new Error("timed out waiting for the block")
    })
    getTxReceipt.mockResolvedValue({ status: TxStatus.PENDING })
    const onSubmitted = vi.fn(async () => {})
    const err = await broadcasterFor(Network.SANDBOX)(PAYLOAD as never, onSubmitted).catch((e) => e)
    expect(err).toBeInstanceOf(TxInFlightError)
    const [, operationId] = onSubmitted.mock.calls[0] as unknown as [string, string]
    expect(getOperationStore().get(operationId)).toMatchObject({ state: "sent", txHash: hash })
  })
})
