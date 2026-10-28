/**
 * The wallet never sends a pot tx or asks for a passkey without the user's tap. The real background
 * mount and the real savings pass run over pots that hit every case that once sent on its own: a
 * closed pot owing payouts, a pot past its refund date, a pot that saves with parked arrivals no slot
 * holds yet, and a pot that arrived through a group. Nothing that signs or sends is reached: neither
 * the pot screen's own senders nor any PaylinkService call that signs or sends, nor the passkey.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { SplitLinkStatus } from "@obsidion/core/types"
import { ContractService, PaylinkService, type PaylinkParams } from "@obsidion/sdk"

const MSK = vi.hoisted(() => ({ value: undefined as unknown }))
const h = vi.hoisted(() => ({
  pots: [] as { potAddress: string; fragment: string }[],
  statusBySecret: new Map<string, unknown>(),
  addressBySecret: new Map<string, string>(),
  paramsByFragment: new Map<string, unknown>(),
  webSenders: {
    sendPotPayouts: vi.fn(),
    refundEveryone: vi.fn(),
    runPotProposal: vi.fn(),
    fundSplitLinkWeb: vi.fn(),
  } as Record<string, ReturnType<typeof vi.fn>>,
  scans: 0,
  parked: 0,
}))

const SAVINGS = {
  portal: "0x" + "5a".repeat(20),
  token: "0x" + "da".repeat(20),
  l2Token: "0x" + "2b".repeat(32),
  plainWithdrawalExecutor: "0x" + "5e".repeat(20),
  l2Broadcaster: "0x" + "b0".repeat(32),
  deployedAtBlock: 1,
}

vi.mock("../../../../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox", l1ChainId: 1 }),
}))
vi.mock("../../../../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => MSK.value }),
}))
vi.mock("../../../../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => deps,
}))
vi.mock("../../../../src/features/paylink/potRoster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/features/paylink/potRoster")>()),
  knownPotContexts: async () => h.pots,
  paylinkEscrowAddress: async (fragment: string) =>
    AztecAddress.fromStringUnsafe(h.pots.find((p) => p.fragment === fragment)!.potAddress),
  rosterTags: async () => [],
  chainBinding: async () => ({ chainId: new Fr(1n), version: new Fr(1n) }),
}))
// The fragment codec needs node's Buffer, which this DOM environment swaps out; the rest is real.
vi.mock("../../../../src/features/paylink/splitLink", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../../src/features/paylink/splitLink")>()
  const { PaylinkService } = await import("@obsidion/sdk")
  const decode = (fragment: string) => h.paramsByFragment.get(fragment) as never
  return {
    ...real,
    ...h.webSenders,
    decodeSplitFragment: decode,
    ownPotKeyMatches: async () => true,
    splitLinkStatus: async (d: never, fragment: string) => {
      const params = decode(fragment)
      const svc = new PaylinkService(d, (d as { account: never }).account, {} as never, {} as never)
      return { params, status: await svc.getSplitLinkStatus(params) }
    },
  }
})
vi.mock("../../../../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({
    records: () => [],
    // Unsigned publishing may stay in the background; none is due here.
    broadcastOperations: vi.fn(async () => "0xbroadcast"),
  }),
}))
vi.mock("../../../../src/features/savings/savingsGateway", () => ({
  getSavingsTuple: async () => SAVINGS,
  getSkySavings: async () => ({
    deployments: {
      main: { portal: "0x" + "71".repeat(20), l2Broadcaster: "0x" + "b1".repeat(32) },
      savings: SAVINGS,
      skyExecutor: "0x" + "5e".repeat(20),
    },
    factory: { address: "0x" + "fa".repeat(20), dai: "0x" + "da".repeat(20) },
  }),
  connectSavingsSigner: async () => ({}),
  activeSavingsSource: () => undefined,
}))
vi.mock("../../../../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({
    portal: "0x" + "71".repeat(20),
    l2Broadcaster: "0x" + "b1".repeat(32),
  }),
  l1PublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "$frozen" ? false : 0n,
    getBlockNumber: async () => 1000n,
    getCode: async () => "0x",
  }),
}))
vi.mock("../../../../src/features/withdraw/withdrawGateway", () => ({
  ownSwapRecoverer: async () => ({ account: "0x" + "ac".repeat(20), secret: "0x01" }),
  withdrawalOptions: async () => ({ portal: {} }),
}))
vi.mock("../../../../src/platform/xmtp/xmtpLifecycle", () => ({ getRequestBroadcaster: () => undefined }))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  readSavingsVault: async () => "0x" + "5b".repeat(20),
  readSavingsPrice: async () => ({ sharePrice: 10n ** 18n, apy: 0.04 }),
  quoteSavingsMove: async () => ({
    escrowTip: 10n ** 17n,
    releaseTip: 10n ** 17n,
    withdrawalFee: 0n,
    fee: 0n,
    net: 0n,
  }),
  ticketNeedsRefresh: () => false,
  scanPotArrivals: async () => {
    h.scans++
    return {
      arrivals: [{ memberIndex: 1, leafIndex: 41n, amount: 25n * 10n ** 18n }],
      scanFrom: 999n,
    }
  },
  findPotDepositEscrows: async () => ({ found: [], next: 0 }),
  potPayoutKeys: async () => [],
  landPotPayouts: async () => ({ scanFrom: 999n, claimed: [], landed: [] }),
  landPotPaid: async () => ({ scanFrom: 999n, claimed: [] }),
}))

const { PotStatusMount, POT_STATUS_POLL_MS } = await import(
  "../../../../src/features/paylink/PotStatusMount"
)

const M = (n: number) => AztecAddress.fromStringUnsafe("0x" + n.toString(16).padStart(64, "0"))
const deps = {
  account: { getAddress: () => M(1) },
  wallet: {},
  tokenService: {},
  contractService: {},
}

/** Every PaylinkService call that signs or sends. */
const SENDERS = [
  "creditSplitArrivals",
  "pushSplitCredits",
  "pushSplitSlots",
  "pushSponsoredSplitSlots",
  "pushOutSplitSlot",
  "executePotProposal",
  "executeSponsoredPotProposal",
  "fundSponsoredSplitLink",
  "sendSponsoredEscrowBatch",
] as const

const proto = PaylinkService.prototype as unknown as Record<string, (...args: unknown[]) => unknown>
const senders = new Map<string, ReturnType<typeof vi.fn>>()

function pot(
  secret: Fr,
  over: Partial<PaylinkParams>,
  status: Partial<SplitLinkStatus>,
): { potAddress: string; fragment: string } {
  const params = {
    paylinkType: "paylinkSplit",
    classId: Fr.random(),
    secret,
    fallbackKeyHash: Fr.random(),
    chainId: 1,
    rollupVersion: 1,
    members: [M(1), M(2)],
    signerPubkeys: [Grumpkin.generator, Grumpkin.generator],
    potThreshold: 2,
    potExpiresAt: 0n,
    ...over,
  } as PaylinkParams
  h.statusBySecret.set(secret.toString(), {
    memberCount: 2,
    mode: "multisig",
    threshold: 2,
    expiresAt: params.potExpiresAt ?? 0n,
    tokenAddress: "0xtoken",
    arrivalPortal: "0x" + "00".repeat(20),
    ended: null,
    settled: false,
    slots: [40n, 60n],
    potTotal: 100n,
    held: 100n,
    contributions: [
      { memberIndex: 0, amount: 40n },
      { memberIndex: 1, amount: 60n },
    ],
    pendingPayouts: [],
    approvedActions: 0,
    ...status,
  })
  const potAddress = AztecAddress.fromBigIntUnsafe(BigInt(h.pots.length + 0x100)).toString()
  const fragment = `pot-${h.pots.length}`
  h.addressBySecret.set(secret.toString(), potAddress)
  h.paramsByFragment.set(fragment, params)
  return { potAddress, fragment }
}

let container: HTMLDivElement
let root: Root
let credentialsGet: ReturnType<typeof vi.fn>

beforeEach(async () => {
  MSK.value = Fr.random()
  vi.spyOn(ContractService, "getInstance").mockReturnValue({
    getContractAddress: async () => AztecAddress.fromStringUnsafe("0x" + "7".padStart(64, "0")),
  } as never)

  for (const name of SENDERS) {
    const spy = vi.fn(async () => {
      throw new Error(`${name} reached from the background`)
    })
    senders.set(name, spy)
    vi.spyOn(proto, name).mockImplementation(spy)
  }
  vi.spyOn(proto, "getSplitLinkStatus").mockImplementation(async function (params) {
    return h.statusBySecret.get((params as PaylinkParams).secret.toString())
  })
  vi.spyOn(proto, "splitArrivalCommitments").mockImplementation(async function (params) {
    const address = h.addressBySecret.get((params as PaylinkParams).secret.toString())!
    return {
      pot: AztecAddress.fromStringUnsafe(address),
      commitments: [Fr.random(), Fr.random()],
      salts: [Fr.random(), Fr.random()],
    }
  })
  vi.spyOn(proto, "creditedSplitArrivals").mockImplementation(async (_p, arrivals) =>
    (arrivals as unknown[]).map(() => false),
  )
  vi.spyOn(proto, "parkSplitArrivals").mockImplementation(async () => {
    h.parked++
  })
  vi.spyOn(proto, "executedPotProposals").mockImplementation(async () => [])

  credentialsGet = vi.fn(async () => {
    throw new Error("passkey asked for from the background")
  })
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: { get: credentialsGet, create: credentialsGet },
  })

  h.pots = []
  for (const spy of Object.values(h.webSenders)) spy.mockClear()
  h.scans = 0
  h.parked = 0
  const now = BigInt(Math.floor(Date.now() / 1000))
  h.pots.push(
    // Closed, with a payout no one has sent.
    pot(
      Fr.random(),
      {},
      {
        ended: "closed",
        settled: true,
        slots: [0n, 60n],
        held: 60n,
        pendingPayouts: [{ memberIndex: 1, amount: 60n }],
      },
    ),
  )
  h.pots.push(
    // A missed goal, well past its refund date.
    pot(Fr.random(), { potExpiresAt: now - 86_400n, potGoal: 1_000n }, {}),
  )
  h.pots.push(
    // Arrived through a group, ended and owing.
    pot(
      Fr.random(),
      { name: "Lisbon" },
      {
        ended: "refunded",
        settled: true,
        pendingPayouts: [{ memberIndex: 0, amount: 40n }],
      },
    ),
  )
  h.pots.push(
    // Saves, past its refund date, with a parked arrival no slot holds yet.
    pot(
      Fr.random(),
      {
        potExpiresAt: now - 86_400n,
        potToken: AztecAddress.fromStringUnsafe(SAVINGS.l2Token),
        potArrivalPortal: EthAddress.fromString(SAVINGS.portal),
      },
      { held: 125n * 10n ** 18n },
    ),
  )

  vi.useFakeTimers({ shouldAdvanceTime: true })
  container = document.createElement("div")
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
  ContractService.resetInstance()
})

describe("the pot background", () => {
  it("reads every pot and parks the saving pot's arrival, but signs and sends nothing", async () => {
    await act(async () => root.render(<PotStatusMount />))
    for (let tick = 0; tick < 3; tick++) {
      await act(async () => vi.advanceTimersByTimeAsync(POT_STATUS_POLL_MS))
    }
    await vi.waitFor(() => expect(h.parked).toBeGreaterThan(0), { timeout: 10_000 })

    // The reads ran: every pot's status, the saving pot's scan and its parking simulation.
    expect(vi.mocked(proto.getSplitLinkStatus).mock.calls.length).toBeGreaterThanOrEqual(4)
    expect(h.scans).toBeGreaterThan(0)

    for (const [name, spy] of senders) expect(spy, name).not.toHaveBeenCalled()
    for (const [name, spy] of Object.entries(h.webSenders)) expect(spy, name).not.toHaveBeenCalled()
    expect(credentialsGet).not.toHaveBeenCalled()
  }, 30_000)
})
