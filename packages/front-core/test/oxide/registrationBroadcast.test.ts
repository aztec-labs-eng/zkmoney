/**
 * A registration's broadcast is sponsored: it sends with no signature from the user. It settles on
 * the fee token's row, so it sweeps every token that row accepts and no other row's. Relayers never
 * rewrite an operation: a token the broadcast leaves out is never swept. It is seen once the PXE
 * holds the `SIPA` event its seeded salt names.
 */
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from "@oxide/l1-contracts"
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { deploymentOfTuples, type OxideDeploymentTable } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  DEFAULT_CONTRACTS,
  getBroadcasterArtifact,
  getHardcodedArtifact,
  OxideSipaIntent,
  type BroadcasterContract,
  type OxideTokenContract,
} from "@obsidion/sdk"
import { RAIL_REGISTRATION_BROADCAST } from "../../src/core/sponsorship/rails"
import type { NameClaimRecord } from "../../src/engine/nameClaims"
import type { PendingRegistrationRecord } from "../../src/engine/registrationRecord"
import {
  createRegistrationBroadcaster,
  readyRegistrationBroadcaster,
  registrationBroadcastSeen,
  type RegistrationBroadcasterDeps,
} from "../../src/oxide/registrationBroadcast"

const MANIFEST_TOKEN = `0x${"d4".repeat(20)}` as Address
const FORWARDING_TABLE = `0x${"fb".repeat(20)}`
const SIPA = `0x${"9f".repeat(20)}`
const USER = AztecAddress.fromStringUnsafe(`0x${"07".repeat(32)}`)
const TX_HASH = `0x${"7a".repeat(32)}`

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
} as unknown as OxideEnvTuple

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
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  fetchSipaEvents,
} = vi.hoisted(() => ({
  assertSubsidySweepsSipa: vi.fn(),
  buildSipaSweepBroadcasts: vi.fn(),
  buildClaimSponsorPayload: vi.fn(async () => ({ leg: "sponsor" })),
  buildClaimSubscribePayload: vi.fn(async ({ gate }: { gate: unknown }) => ({
    leg: "subscribe",
    gate,
  })),
  fetchSipaEvents: vi.fn(),
}))

async function sdkMock(importOriginal: () => Promise<typeof import("@obsidion/sdk")>) {
  return {
    ...(await importOriginal()),
    assertSubsidySweepsSipa,
    buildSipaSweepBroadcasts,
    buildClaimSponsorPayload,
    buildClaimSubscribePayload,
    claimFpcSponsoredFee: () => ({}),
    encodeRegistrationProofs: () => "0x",
    fetchSipaEvents,
  }
}
vi.mock("@obsidion/sdk", sdkMock) // debt-check-ignore: the sweep and claim payload builders take no seam; moved with them from web-wallet's webRegistrationBroadcastTokens tests

const PAYLOAD = {
  sipaAddress: SIPA,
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
}

const SPONSOR = {
  fpcAddress: AztecAddress.ZERO,
  fpcArtifact: {},
  railId: 0,
  policy: {},
  subscribe: undefined,
}

const [TOKEN_ARTIFACT, BUNDLED_BROADCASTER] = await Promise.all([
  getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
  getBroadcasterArtifact(),
])
/** The class catalog's artifact for the broadcaster's instance, which is not the bundled one. */
const CATALOG_BROADCASTER = { ...BUNDLED_BROADCASTER }

/** A wallet whose user is away: it sends a tx only when nobody has to sign it. */
function unattendedWallet() {
  const sent: { payload: unknown; opts: Record<string, unknown> }[] = []
  const wallet = {
    pxe: { registerContractClass: async () => {}, registerContract: async () => {} },
    node: { getContract: async () => ({ currentContractClassId: "0x01" }) },
    async sendTx(payload: unknown, opts: Record<string, unknown>) {
      if (opts.from !== NO_FROM) throw new Error("the user is away and cannot sign")
      sent.push({ payload, opts })
      return { receipt: { txHash: { toString: () => TX_HASH } } }
    },
  }
  return { wallet: wallet as never, sent }
}

/** A registration's broadcaster on `network`, over an L1 where `deployed` SIPAs have code. */
function harness(
  opts: {
    network?: Network
    table?: OxideDeploymentTable
    deployed?: string[]
    sponsor?: Partial<typeof SPONSOR> & { subscribe?: { gate: unknown } }
  } = {},
) {
  const { network = Network.SANDBOX, table = twoRows(MANIFEST_TOKEN), deployed = [] } = opts
  const { wallet, sent } = unattendedWallet()
  const claims: NameClaimRecord[] = []
  const claimsAtSponsor: NameClaimRecord[][] = []
  const client = {
    getCode: async ({ address }: { address: string }) =>
      (deployed.includes(address) ? "0x60" : "0x") as Hex,
  }
  const read = <T>(value: T) => ({ read: async () => value })
  const deps: RegistrationBroadcasterDeps = {
    wallet,
    account: { getAddress: () => USER } as never,
    contractService: { getArtifactForContract: async () => TOKEN_ARTIFACT } as never,
    handle: "alice",
    page: {
      config: { l1ChainId: network === Network.MAINNET ? 1 : 31337 },
      chain: {
        oxideTuple: read(TUPLE),
        feeTokenBridgeTuple: read(TUPLE),
        sipaDeploymentTable: (forwardingTable: string) =>
          read(forwardingTable === FORWARDING_TABLE ? table : undefined),
        broadcasterArtifact: async () => CATALOG_BROADCASTER,
      },
      client: () => client,
    } as unknown as RegistrationBroadcasterDeps["page"],
    nameClaims: { put: async (claim) => void claims.push(claim) },
    sponsor: async (railName) => {
      if (railName !== RAIL_REGISTRATION_BROADCAST) throw new Error(`no sponsor on ${railName}`)
      claimsAtSponsor.push([...claims])
      return { ...SPONSOR, ...opts.sponsor } as never
    },
  }
  return { deps, broadcast: createRegistrationBroadcaster(deps), client, sent, claimsAtSponsor }
}

async function broadcastCall(opts: Parameters<typeof harness>[0] = {}) {
  const h = harness(opts)
  await expect(h.broadcast(PAYLOAD as never)).resolves.toBe(TX_HASH)
  expect(buildSipaSweepBroadcasts).toHaveBeenCalledTimes(1)
  const [notifier, broadcaster, params] = buildSipaSweepBroadcasts.mock.calls[0] as [
    OxideTokenContract,
    BroadcasterContract,
    Record<string, unknown> & { routes: { token: string; depositSubsidy: string }[] },
  ]
  return { ...h, notifier, broadcaster, params }
}

describe("createRegistrationBroadcaster", () => {
  beforeEach(() => {
    assertSubsidySweepsSipa.mockReset().mockResolvedValue(undefined)
    buildSipaSweepBroadcasts.mockReset().mockReturnValue([])
  })

  it("omits the deploy call for a SIPA that already has code", async () => {
    const { params } = await broadcastCall({ deployed: [SIPA] })
    expect(params.deployed).toBe(true)
    expect(assertSubsidySweepsSipa).not.toHaveBeenCalled()
  })

  it("publishes the registration intent once the subsidy is known to deploy the payload's SIPA", async () => {
    const { client, params } = await broadcastCall()
    const fee = twoRows(MANIFEST_TOKEN).rows[0]!.bridge
    expect(assertSubsidySweepsSipa).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        routes: [
          { token: fee.underlying, portal: fee.portal, depositSubsidy: fee.tuple.depositSubsidy },
        ],
        sipaFactory: TUPLE.sipaFactory,
        intent: OxideSipaIntent.Registration,
        deployArgs: PAYLOAD.sipaArgs,
        intentData: PAYLOAD.registrationData,
        sipa: SIPA,
      }),
    )
    expect(params.intent).toBe(OxideSipaIntent.Registration)
  })

  it("does not publish when the subsidy would deploy another SIPA", async () => {
    const refused = new Error("would deploy")
    assertSubsidySweepsSipa.mockRejectedValue(refused)
    const { broadcast, sent } = harness()
    await expect(broadcast(PAYLOAD as never)).rejects.toBe(refused)
    expect(buildSipaSweepBroadcasts).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it("sends with no user signature: the rail's subscription is the eligibility", async () => {
    const { sent } = await broadcastCall()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.opts).toMatchObject({ sendMessagesAs: USER, additionalScopes: [USER] })
  })

  it.each([
    ["rides the rail's subscription", undefined, { leg: "sponsor" }],
    [
      "folds the rail's subscribe leg in",
      { gate: "nameClaim" },
      { leg: "subscribe", gate: "nameClaim" },
    ],
  ])("%s", async (_name, subscribe, payload) => {
    const { sent } = await broadcastCall({ sponsor: { subscribe } })
    expect(sent[0]!.payload).toEqual(payload)
  })

  it.each([
    ["without terms", PAYLOAD.signedTerms, undefined],
    [
      "with its signed terms",
      { fee: 5n, minDeposit: 6n, nonce: 7n, deadline: 8n, signature: "0x99" },
      { fee: "5", minDeposit: "6", nonce: "7", deadline: "8", signature: "0x99" },
    ],
  ])(
    "caches the fresh claim %s before the rail's sponsor reads it",
    async (_name, signedTerms, terms) => {
      buildSipaSweepBroadcasts.mockReturnValue([])
      const { broadcast, claimsAtSponsor } = harness()
      await broadcast({ ...PAYLOAD, signedTerms } as never)
      expect(claimsAtSponsor).toHaveLength(1)
      const [claim] = claimsAtSponsor[0]!
      expect(claim).toMatchObject({
        address: USER.toString(),
        handle: "alice",
        nonce: "1",
        deadline: "2",
        signature: "0x",
      })
      expect(claim!.terms).toEqual(terms)
    },
  )

  it("registers the broadcaster the chain's artifact read resolved", async () => {
    const { broadcaster } = await broadcastCall()
    expect(broadcaster.address.equals(AztecAddress.fromStringUnsafe(TUPLE.l2Broadcaster!))).toBe(
      true,
    )
    expect(broadcaster.artifact).toBe(CATALOG_BROADCASTER)
  })

  it.each([Network.SANDBOX])(
    "broadcasts the fee token's row alone on %s, notified on its bridge's L2 token",
    async (network) => {
      const { notifier, params, sent } = await broadcastCall({ network })
      expect(params.routes.map(({ token }) => token.toLowerCase())).toEqual([
        MANIFEST_TOKEN.toLowerCase(),
      ])
      expect(notifier.address.equals(AztecAddress.fromStringUnsafe(TUPLE.l2Token!))).toBe(true)
      expect(sent).toHaveLength(1)
    },
  )

  it("sweeps the mainnet swap inputs through the DAI fee row's subsidy", async () => {
    const table = twoRows(MAINNET_DAI.toString())
    const { params } = await broadcastCall({ network: Network.MAINNET, table })
    const subsidy = table.rows[0]!.bridge.tuple.depositSubsidy
    expect(
      params.routes.map(({ token, depositSubsidy }) => [token.toLowerCase(), depositSubsidy]),
    ).toEqual(
      [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT].map((token) => [
        token.toString().toLowerCase(),
        subsidy,
      ]),
    )
  })
})

describe("readyRegistrationBroadcaster", () => {
  beforeEach(() => {
    assertSubsidySweepsSipa.mockReset().mockResolvedValue(undefined)
    buildSipaSweepBroadcasts.mockReset().mockReturnValue([])
  })

  it("refuses before any payload exists when the rail's sponsor refuses", async () => {
    const h = harness()
    const refused = new WalletError("sponsorship.unconfirmed")
    const sponsor = async (): Promise<never> => {
      throw refused
    }
    await expect(readyRegistrationBroadcaster({ ...h.deps, sponsor })).rejects.toBe(refused)
    expect(h.sent).toEqual([])
  })

  it("checks the rail before the claim is cached, and builds the send's leg from the fresh claim", async () => {
    const h = harness()
    const legs = [{ gate: "stale" }, { gate: "fresh" }]
    const broadcast = await readyRegistrationBroadcaster({
      ...h.deps,
      sponsor: async (railName) => ({
        ...(await h.deps.sponsor(railName)),
        subscribe: legs.shift(),
      }),
    })
    expect(h.claimsAtSponsor).toEqual([[]])

    await broadcast(PAYLOAD as never)
    expect(h.claimsAtSponsor[1]).toHaveLength(1)
    expect(h.sent[0]!.payload).toEqual({ leg: "subscribe", gate: "fresh" })
  })
})

describe("registrationBroadcastSeen", () => {
  const SALT = `0x${"ab".repeat(32)}`
  /** The salt as the rail seeded it, in its own case. */
  const SEEDED = `0x${"AB".repeat(32)}`
  const RECORD = { sipaAddress: SIPA, l2Address: USER.toString() } as PendingRegistrationRecord
  const chain = { oxideTuple: { read: async () => TUPLE } }
  const wallet = {} as never
  const deposits = (messageSecret?: string) => ({
    get: async (address: string) => (address === SIPA ? ({ messageSecret } as never) : undefined),
  })

  /** The PXE holds `events` for the record's account on the deployment's L2 token. */
  function holding(events: { salt: string; block: number }[]) {
    fetchSipaEvents
      .mockReset()
      .mockImplementation(
        async (
          _wallet,
          token: AztecAddress,
          recipient: AztecAddress,
          filter?: { fromBlock: number },
        ) =>
          token.equals(AztecAddress.fromStringUnsafe(TUPLE.l2Token!)) && recipient.equals(USER)
            ? events
                .filter(({ block }) => block >= (filter?.fromBlock ?? 0))
                .map(({ salt }) => ({ sharedSecretSalt: { toString: () => salt } }))
            : [],
      )
  }

  it.each([
    ["is seen once the PXE holds the event its seeded salt names", SALT, undefined, true],
    ["is not seen while no event carries its salt", `0x${"cd".repeat(32)}`, undefined, false],
    ["is seen on a republish from the republish block on", SALT, 10, true],
    ["is not seen on a republish by an event before it", SALT, 11, false],
  ])("%s", async (_name, salt, sinceBlock, seen) => {
    holding([{ salt, block: 10 }])
    await expect(
      registrationBroadcastSeen(deposits(SEEDED), RECORD, { chain }, wallet, sinceBlock),
    ).resolves.toBe(seen)
  })

  it("cannot tell for a deposit the rail never seeded", async () => {
    holding([{ salt: SALT, block: 10 }])
    await expect(
      registrationBroadcastSeen(deposits(undefined), RECORD, { chain }, wallet),
    ).rejects.toThrow(WalletError)
  })
})
