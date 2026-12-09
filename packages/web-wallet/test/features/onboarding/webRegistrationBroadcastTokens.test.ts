/**
 * A registration settles on the fee token's row, so its broadcast sweeps every token that row accepts and no other
 * row's. Relayers never rewrite an operation: a token the broadcast leaves out is never swept.
 */
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fakeReads } from "../../support/fakeReads"
import type { Address } from "viem"
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import { Network } from "@obsidion/core/constants"
import { deploymentOfTuples, type OxideDeploymentTable } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

const MANIFEST_TOKEN = `0x${"d4".repeat(20)}` as Address
const FORWARDING_TABLE = `0x${"fb".repeat(20)}`

const TUPLE = {
  ensDomain: "zk.money",
  l2Broadcaster: `0x${"0b".repeat(32)}`,
  l2Token: `0x${"0c".repeat(32)}`,
  portal: `0x${"a0".repeat(20)}`,
  sipaFactory: `0x${"f0".repeat(20)}`,
  operationExecutor: `0x${"e0".repeat(20)}`,
  depositSubsidy: `0x${"5b".repeat(20)}`,
  token: MANIFEST_TOKEN,
  underlying: MANIFEST_TOKEN,
}

const rowTuple = (token: string, byte: string, feeToken: string): OxideEnvTuple => ({
  version: "v6",
  gitSha: "",
  timestamp: "2026-10-14T00:00:00.000Z",
  deployedAt: "2026-10-14T00:00:00.000Z",
  portal: `0x${byte.repeat(20)}`,
  token,
  underlying: token,
  l2Token: `0x${byte.repeat(32)}`,
  enclaveUrl: "https://enclave.example/rpc",
  pcr0: "",
  rollupVersion: "1",
  forwardingTable: FORWARDING_TABLE,
  feeToken,
  depositSubsidy: `0x${byte.replace(/^./, "5").repeat(20)}`,
})

/** A fee-token row that prices registrations, and a second row that takes deposits alone. */
function twoRows(feeToken: string): OxideDeploymentTable {
  const deployment = deploymentOfTuples([
    rowTuple(feeToken, "a0", feeToken),
    rowTuple(`0x${"e2".repeat(20)}`, "a2", feeToken),
  ])
  const terms = { sweepTip: 1n, beneficiaryFee: 0n }
  return {
    deployment,
    rows: [
      {
        bridge: deployment.bridges[0]!,
        intents: { deposit: terms, registration: terms },
        txAmountCap: 1n,
      },
      { bridge: deployment.bridges[1]!, intents: { deposit: terms }, txAmountCap: 1n },
    ],
  }
}

const {
  assertSubsidySweepsSipa,
  buildSipaSweepBroadcasts,
  buildSipaSweepRelays,
  sponsoredRelay,
  balanceOf,
  sendTx,
  getCode,
  broadcasterArtifact,
  sipaDeploymentTable,
  noticeboardPostInteractions,
} = vi.hoisted(() => ({
  noticeboardPostInteractions: vi.fn(),
  assertSubsidySweepsSipa: vi.fn(),
  buildSipaSweepBroadcasts: vi.fn(),
  buildSipaSweepRelays: vi.fn(),
  sponsoredRelay: vi.fn(),
  balanceOf: vi.fn(),
  sendTx: vi.fn(),
  getCode: vi.fn(),
  broadcasterArtifact: vi.fn(async (..._args: unknown[]) => ({})),
  sipaDeploymentTable: vi.fn(),
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  assertSubsidySweepsSipa,
  buildSipaSweepBroadcasts,
  buildSipaSweepRelays,
  noticeboardPostInteractions,
  buildClaimSponsorPayload: async () => ({}),
  claimFpcSponsoredFee: () => ({}),
  encodeRegistrationProofs: () => "0x",
  BroadcasterContract: { at: () => ({}) },
  OxideTokenContract: { at: (address: AztecAddress) => ({ l2Token: address.toString() }) },
  ensureContractRegisteredInPXE: async () => {},
}))

import { OxideSipaIntent } from "@obsidion/sdk"
import { openTestSession } from "../../support/session"
import { seedDeviceKeys, closeTestSession } from "../../support/page"
import { createRegistrationBroadcaster } from "@obsidion/front-core"

const PAYLOAD = {
  sipaAddress: `0x${"9f".repeat(20)}`,
  recipient: `0x${"01".repeat(32)}`,
  sharedSecretSalt: "0x02",
  sipaArgs: {
    resweepable: false,
    intentHash: `0x${"33".repeat(32)}`,
    forwardingTable: FORWARDING_TABLE,
  },
  registrationData: "0x",
  consentSig: "0x",
  bootstrap: `0x${"44".repeat(20)}`,
  domainAuth: { nonce: 1n, deadline: 2n, signature: "0x" },
  signedTerms: { fee: 0n, minDeposit: 0n, nonce: 0n, deadline: 0n, signature: "0x" },
  r1Install: {},
  recovery: [],
}

const RELAY = {
  ledger: `0x${"0e".repeat(32)}`,
  sponsor: `0x${"05".repeat(32)}`,
  vault: `0x${"7a".repeat(20)}`,
  executor: `0x${"7b".repeat(20)}`,
}
const BENEFICIARY = `0x${"be".repeat(20)}`
const ACCOUNT = AztecAddress.fromStringUnsafe(`0x${"07".repeat(32)}`)
/** The fee-token bridge's tuple: a test of a relay deployment gives it a `relay` section. */
let feeTuple: object = TUPLE
const tuples = { oxideTuple: async () => TUPLE, feeTokenBridgeTuple: async () => feeTuple }
/** The L1 the broadcast reads the SIPA's code and its token balances on. */
const L1 = { getCode, readContract: balanceOf }
/** The page's sponsors, riding the broadcast rail with no subscribe leg. */
const sponsors = {
  context: async () => ({
    fpcAddress: AztecAddress.ZERO,
    fpcArtifact: {},
    railId: 0,
    policy: {},
    subscribe: undefined,
  }),
}
const session = (config: object) =>
  ({
    nameClaims: { put: async () => {} },
    page: {
      config,
      chain: {
        ...fakeReads({
          sipaDeploymentTable,
          broadcasterArtifact,
          sponsoredRelay,
          tokenMetadata: async () => ({ symbol: "T", decimals: 18 }),
          ...tuples,
        }),
        l1Client: () => L1,
      },
      sponsors,
    },
  } as never)

function broadcaster(network: Network) {
  const config = { network, l1ChainId: network === Network.MAINNET ? 1 : 31337 }
  return createRegistrationBroadcaster({
    wallet: {
      pxe: { registerContractClass: async () => {}, registerContract: async () => {} },
      node: { getContract: async () => ({}) },
      sendTx,
    } as never,
    account: { getAddress: () => ACCOUNT } as never,
    contractService: { getArtifactForContract: async () => ({}) } as never,
    handle: "alice",
    session: session(config),
  })
}

async function broadcastCall(network: Network) {
  const broadcast = broadcaster(network)
  await broadcast(PAYLOAD as never)
  expect(buildSipaSweepBroadcasts).toHaveBeenCalledTimes(1)
  const [notifier, , params] = buildSipaSweepBroadcasts.mock.calls[0]
  return { notifier, params }
}

async function broadcastTokens(network: Network): Promise<string[]> {
  const { params } = await broadcastCall(network)
  return (params.routes as { token: string }[]).map(({ token }) => token.toLowerCase())
}

describe("createRegistrationBroadcaster funding tokens", () => {
  afterEach(closeTestSession)
  beforeEach(async () => {
    // The broadcast caches its fresh claim in the account's session.
    await seedDeviceKeys({ storageId: "a1" })
    openTestSession()
    assertSubsidySweepsSipa.mockReset().mockResolvedValue(undefined)
    buildSipaSweepBroadcasts.mockReset().mockReturnValue([])
    noticeboardPostInteractions.mockReset().mockResolvedValue([])
    sendTx.mockReset().mockResolvedValue({ receipt: { txHash: { toString: () => "0x01" } } })
    getCode.mockReset().mockResolvedValue(undefined)
    sipaDeploymentTable.mockReset().mockResolvedValue(twoRows(MANIFEST_TOKEN))
    feeTuple = TUPLE
  })

  it("omits the deploy call for a SIPA that already has code", async () => {
    getCode.mockResolvedValue("0x6080")
    await broadcastTokens(Network.SANDBOX)
    expect(getCode).toHaveBeenCalledWith({ address: PAYLOAD.sipaAddress })
    expect(buildSipaSweepBroadcasts.mock.calls[0][2].deployed).toBe(true)
    expect(assertSubsidySweepsSipa).not.toHaveBeenCalled()
  })

  it("publishes the registration intent once the subsidy is known to deploy the payload's SIPA", async () => {
    await broadcastTokens(Network.SANDBOX)
    const fee = twoRows(MANIFEST_TOKEN).rows[0]!.bridge
    expect(assertSubsidySweepsSipa).toHaveBeenCalledWith(
      L1,
      expect.objectContaining({
        routes: [
          { token: fee.underlying, portal: fee.portal, depositSubsidy: fee.tuple.depositSubsidy },
        ],
        sipaFactory: TUPLE.sipaFactory,
        intent: OxideSipaIntent.Registration,
        deployArgs: PAYLOAD.sipaArgs,
        intentData: PAYLOAD.registrationData,
        sipa: PAYLOAD.sipaAddress,
      }),
    )
    const [, , params] = buildSipaSweepBroadcasts.mock.calls[0]
    expect(params.intent).toBe(OxideSipaIntent.Registration)
  })

  it("does not publish when the subsidy would deploy another SIPA", async () => {
    assertSubsidySweepsSipa.mockRejectedValue(new Error("would deploy"))
    // The PXE is readied beside the L1 checks, so the wallet answers that half.
    const broadcast = broadcaster(Network.SANDBOX)
    await expect(broadcast(PAYLOAD as never)).rejects.toThrow("would deploy")
    expect(buildSipaSweepBroadcasts).not.toHaveBeenCalled()
    expect(sendTx).not.toHaveBeenCalled()
  })

  it.each([Network.SANDBOX])(
    "broadcasts the fee token's row alone on %s, notified on its bridge's L2 token",
    async (network) => {
      const { notifier, params } = await broadcastCall(network)
      expect(params.routes.map(({ token }: { token: string }) => token.toLowerCase())).toEqual([
        MANIFEST_TOKEN.toLowerCase(),
      ])
      expect(notifier).toEqual({ l2Token: TUPLE.l2Token })
      expect(sipaDeploymentTable).toHaveBeenCalledWith(FORWARDING_TABLE)
      expect(sendTx).toHaveBeenCalledTimes(1)
    },
  )

  it("sweeps the mainnet swap inputs through the DAI fee row's subsidy", async () => {
    const table = twoRows(MAINNET_DAI.toString())
    sipaDeploymentTable.mockResolvedValue(table)
    const { params } = await broadcastCall(Network.MAINNET)
    const subsidy = table.rows[0]!.bridge.tuple.depositSubsidy
    expect(
      params.routes.map(({ token, depositSubsidy }: { token: string; depositSubsidy: string }) => [
        token.toLowerCase(),
        depositSubsidy,
      ]),
    ).toEqual(
      [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT].map((token) => [
        token.toString().toLowerCase(),
        subsidy,
      ]),
    )
  })
})

describe("createRegistrationBroadcaster on a relay deployment", () => {
  /** Whether the account holds an allowance on the relay sponsor. Its first relay rides with `subscribe`. */
  let subscribed: boolean
  const SPONSORED = {
    sponsor: {
      address: RELAY.sponsor,
      methods: { is_subscribed: () => ({ simulate: async () => ({ result: subscribed }) }) },
    },
    user: ACCOUNT,
  }
  const REQUESTS = [{ id: `0x${"ab".repeat(32)}`, quote: { deadline: 1_800_082_800n } }]
  const mainnetTable = () => {
    const table = twoRows(MAINNET_DAI.toString())
    return {
      ...table,
      rows: table.rows.map((row) => ({ ...row, txAmountCap: 10n ** 30n })),
      beneficiary: BENEFICIARY,
    }
  }
  /** The tokens the registration address holds, by lowercase address. */
  let held: Record<string, bigint>
  const tokens = () =>
    (buildSipaSweepRelays.mock.calls[0][2].routes as { token: string }[]).map(({ token }) =>
      token.toLowerCase(),
    )

  afterEach(closeTestSession)
  beforeEach(async () => {
    await seedDeviceKeys({ storageId: "a1" })
    openTestSession()
    feeTuple = { ...TUPLE, relay: RELAY }
    held = {}
    subscribed = true
    noticeboardPostInteractions.mockReset().mockResolvedValue([])
    assertSubsidySweepsSipa.mockReset().mockResolvedValue(undefined)
    buildSipaSweepBroadcasts.mockReset().mockReturnValue([])
    buildSipaSweepRelays.mockReset().mockResolvedValue({ interactions: [], requests: REQUESTS })
    sponsoredRelay.mockReset().mockResolvedValue(SPONSORED)
    balanceOf
      .mockReset()
      .mockImplementation(
        async ({ address }: { address: string }) => held[address.toLowerCase()] ?? 0n,
      )
    sendTx.mockReset().mockResolvedValue({ receipt: { txHash: { toString: () => "0x01" } } })
    getCode.mockReset().mockResolvedValue("0x6080")
    sipaDeploymentTable.mockReset().mockResolvedValue(mainnetTable())
  })

  it("requests relays from the account's allowance, tipping the fee beneficiary, and never broadcasts", async () => {
    await broadcaster(Network.MAINNET)(PAYLOAD as never)

    expect(buildSipaSweepBroadcasts).not.toHaveBeenCalled()
    expect(sponsoredRelay).toHaveBeenCalledWith(expect.anything(), RELAY, ACCOUNT)
    const [notifier, relay, params] = buildSipaSweepRelays.mock.calls[0]
    expect(notifier).toEqual({ l2Token: TUPLE.l2Token })
    expect(relay).toEqual({ ...SPONSORED, tipRecipient: BENEFICIARY })
    expect(params.intent).toBe(OxideSipaIntent.Registration)
    expect(sendTx).toHaveBeenCalledTimes(1)
  })

  it("names only the token the address holds", async () => {
    held = { [MAINNET_USDC.toString().toLowerCase()]: 10n ** 9n }
    await broadcaster(Network.MAINNET)(PAYLOAD as never)

    expect(tokens()).toEqual([MAINNET_USDC.toString().toLowerCase()])
  })

  it("names every accepted token for an address that is published before it is funded", async () => {
    await broadcaster(Network.MAINNET)(PAYLOAD as never)

    expect(tokens()).toEqual(
      [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT].map((token) => token.toString().toLowerCase()),
    )
  })

  it("names the fee token and the next of the table when a first relay has room for two sweeps", async () => {
    // The event, `subscribe` and a recovery post leave two of a sponsored tx's five calls.
    subscribed = false
    noticeboardPostInteractions.mockResolvedValue([{ request: async () => ({ calls: [] }) }])
    await broadcaster(Network.MAINNET)(PAYLOAD as never)

    expect(tokens()).toEqual(
      [MAINNET_DAI, MAINNET_USDC].map((token) => token.toString().toLowerCase()),
    )
  })

  it("hands the tx's relay requests to whoever saves its hash", async () => {
    const saved: unknown[][] = []
    sendTx.mockImplementation(async (_payload, opts: { onTxHash(hash: string): Promise<void> }) => {
      await opts.onTxHash("0x01")
      return { receipt: { txHash: { toString: () => "0x01" } } }
    })
    await broadcaster(Network.MAINNET)(PAYLOAD as never, {
      onTxHash: async (...args) => void saved.push(args),
    })

    expect(saved).toEqual([["0x01", [{ id: REQUESTS[0]!.id, deadline: 1_800_082_800 }]]])
  })

  it("sends nothing when the batch would carry more calls than a sponsored tx takes", async () => {
    // The event, the first relay's `subscribe`, three sweeps and a recovery post.
    buildSipaSweepRelays.mockResolvedValue({ interactions: Array(6).fill({}), requests: [] })

    await expect(broadcaster(Network.MAINNET)(PAYLOAD as never)).rejects.toMatchObject({
      code: "deposit.broadcastTooLarge",
    })
    expect(sendTx).not.toHaveBeenCalled()
  })
})
