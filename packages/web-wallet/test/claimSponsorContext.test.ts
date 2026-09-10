// @vitest-environment node
import { describe, expect, it, vi } from "vitest"

const {
  loadClaimFpcPolicy,
  loadClaimFpcPolicyForTargets,
  registerSponsorFpc,
  hasClaimFpcSubscription,
  resolveDeployedVersion,
} = vi.hoisted(() => ({
  loadClaimFpcPolicy: vi.fn(),
  loadClaimFpcPolicyForTargets: vi.fn(),
  registerSponsorFpc: vi.fn(),
  hasClaimFpcSubscription: vi.fn(),
  resolveDeployedVersion: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  loadClaimFpcPolicy,
  loadClaimFpcPolicyForTargets,
  registerSponsorFpc,
  hasClaimFpcSubscription,
  resolveDeployedVersion,
}))
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => CURRENT_TUPLE,
}))
// The wallet boots from a config profile, so getConfig() throws until one resolves. This suite is
// about registration ordering and never reads a config field, so it stubs the accessor rather than
// standing up a profile fetch.
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
const { registrationGateWitness } = vi.hoisted(() => ({ registrationGateWitness: vi.fn() }))
vi.mock("../src/features/onboarding/registrationRail", () => ({ registrationGateWitness }))
const { collectOnboardingKeys, buildClaimSubscribeWitness, setupPubkeyHalves } = vi.hoisted(() => ({
  collectOnboardingKeys: vi.fn(),
  buildClaimSubscribeWitness: vi.fn(),
  setupPubkeyHalves: vi.fn(),
}))
vi.mock("../src/features/onboarding/oxideOnboarding", () => ({
  collectOnboardingKeys,
  buildClaimSubscribeWitness,
  setupPubkeyHalves,
}))
const { nameClaimRecord } = vi.hoisted(() => ({ nameClaimRecord: vi.fn() }))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  NameClaimStore: { get: () => ({ get: nameClaimRecord }) },
}))

import type { OxideEnvTuple } from "@obsidion/core/types"
import { railByName } from "@obsidion/sdk"
import { claimSponsorContext } from "../src/features/onboarding/accountSetup"
import { RAIL_REGISTRATION_BROADCAST, RAIL_REGISTERED } from "../src/features/onboarding/rails"

const tuple = (version: string, l2Token: string) =>
  ({ version, l2Token } as unknown as OxideEnvTuple)
const CURRENT_TUPLE = tuple("v7", `0x${"02".repeat(32)}`)
const HISTORIC_TUPLE = tuple("v6", `0x${"01".repeat(32)}`)
const POLICY = { root: "0xpolicy" }
const BUNDLED = { name: "ClaimFPC:bundled" }
const REGISTERED = { name: "ClaimFPC:registered" }
/** The deployment's second rail: what the wallet's declared name resolves to. */
const SPONSORED_RAIL = { railId: 1, name: RAIL_REGISTERED, gate: "nameClaim", policy: POLICY }

const address = (s: string) => ({ toString: () => s } as never)

/** The FPC on chain runs this build's own generation, so its artifact is the bundled one. */
const currentGeneration = () =>
  resolveDeployedVersion.mockResolvedValue({
    supported: true,
    family: "claimFpc",
    interfaceId: "claim-fpc-v2",
    classId: "0xclass",
    loadArtifact: async () => BUNDLED,
  })

function deps(fpc: string, account: string) {
  currentGeneration()
  loadClaimFpcPolicy.mockResolvedValue({ rail: SPONSORED_RAIL, fpcAddress: address(fpc) })
  return {
    wallet: { pxe: {}, node: {} },
    account: { getAddress: () => address(account) },
    contractService: { getArtifactForContract: vi.fn().mockResolvedValue(BUNDLED) },
  } as never
}

describe("claimSponsorContext", () => {
  it("registers the FPC before reading its subscription utility", async () => {
    const order: string[] = []
    registerSponsorFpc.mockImplementation(async () => {
      order.push("register")
      return REGISTERED
    })
    hasClaimFpcSubscription.mockImplementation(async () => {
      order.push("read")
      return true
    })

    const sponsor = await claimSponsorContext(deps("0xfpc1", "0xacc1"), RAIL_REGISTERED)

    // A read against an unregistered FPC throws, and the throw reads as "unsubscribed" — which
    // replays the rail's one-per-identity nullifier on any device whose PXE never held the FPC.
    expect(order).toEqual(["register", "read"])
    // The read runs against the registered artifact, not the bundled one it was built from.
    expect(hasClaimFpcSubscription.mock.calls[0][2]).toBe(REGISTERED)
    expect(sponsor.fpcArtifact).toBe(REGISTERED)
    expect(sponsor.subscribe).toBeUndefined()
  })

  it("carries the id, gate and policy of the rail it was asked for", async () => {
    registerSponsorFpc.mockReset()
    hasClaimFpcSubscription.mockReset()
    registerSponsorFpc.mockResolvedValue(REGISTERED)
    hasClaimFpcSubscription.mockResolvedValue(true)

    const sponsor = await claimSponsorContext(deps("0xfpc3", "0xacc3"), RAIL_REGISTERED)

    // The wallet declares a NAME; the deployment's manifest decides which rail_id that is, and
    // every leg of the batch — the entrypoint's rail_id, the policy it proves against, the
    // subscription it reads — has to come from that one answer.
    expect(loadClaimFpcPolicy.mock.calls[0][1]).toBe(RAIL_REGISTERED)
    expect(sponsor.railId).toBe(SPONSORED_RAIL.railId)
    expect(sponsor.gate).toBe(SPONSORED_RAIL.gate)
    expect(sponsor.policy).toBe(POLICY)
    // The subscription read is scoped to the same rail.
    expect(hasClaimFpcSubscription.mock.calls[0][4]).toBe(SPONSORED_RAIL.railId)
  })

  it("registers on every sponsored op, including one riding the memoized answer", async () => {
    registerSponsorFpc.mockReset()
    hasClaimFpcSubscription.mockReset()
    registerSponsorFpc.mockResolvedValue(REGISTERED)
    hasClaimFpcSubscription.mockResolvedValue(true)

    await claimSponsorContext(deps("0xfpc2", "0xacc2"), RAIL_REGISTERED)
    await claimSponsorContext(deps("0xfpc2", "0xacc2"), RAIL_REGISTERED)

    // The FPC's entrypoint needs the instance in the PXE whichever leg the batch rides, so
    // registration is per op; only the chain answer is memoized.
    expect(registerSponsorFpc).toHaveBeenCalledTimes(2)
    expect(hasClaimFpcSubscription).toHaveBeenCalledTimes(1)
  })
})

const STRICT_POLICY = { root: "0xstrict" }
/** The shipped deployment: the one-shot broadcast rail first, then the refilling product rail. */
const DEPLOYED_RAILS = [
  { railId: 0, name: RAIL_REGISTRATION_BROADCAST, gate: "nameClaim", policy: STRICT_POLICY },
  { railId: 1, name: RAIL_REGISTERED, gate: "registration", policy: POLICY },
]

const NAME_CLAIM = { nameHash: new Uint8Array(32) }
const SETUP_PUBKEY = { x: [1], y: [2] }
const REGISTRATION_GATE = { kind: "registration", secret: "0x0", leafIndex: "0x9" }

function manifestDeps(fpc: string, account: string, initialized = false) {
  currentGeneration()
  vi.clearAllMocks()
  loadClaimFpcPolicy.mockImplementation(async (_service: unknown, name: string) => ({
    rail: railByName(DEPLOYED_RAILS as never, name),
    fpcAddress: address(fpc),
  }))
  registerSponsorFpc.mockResolvedValue(REGISTERED)
  hasClaimFpcSubscription.mockResolvedValue(false)
  nameClaimRecord.mockResolvedValue({
    handle: "taga",
    signature: "0xsig",
    nonce: "1",
    deadline: "2",
    nameHash: "0xnode",
  })
  collectOnboardingKeys.mockResolvedValue({ secretKey: "0xmsk", pubkeyHex: "0xpub" })
  buildClaimSubscribeWitness.mockResolvedValue(NAME_CLAIM)
  setupPubkeyHalves.mockReturnValue(SETUP_PUBKEY)
  registrationGateWitness.mockResolvedValue({ gate: REGISTRATION_GATE })
  return {
    wallet: { pxe: {}, node: {} },
    account: { getAddress: () => address(account), getIsInitialized: async () => initialized },
    contractService: { getArtifactForContract: vi.fn().mockResolvedValue(BUNDLED) },
  } as never
}

describe("the rail a flow declares decides what its subscribe leg carries", () => {
  it("mints a NameClaim witness on the broadcast rail, and folds account setup in", async () => {
    const sponsor = await claimSponsorContext(
      manifestDeps("0xfpc4", "0xacc4"),
      RAIL_REGISTRATION_BROADCAST,
    )

    expect(sponsor.railId).toBe(0)
    expect(sponsor.policy).toBe(STRICT_POLICY)
    expect(sponsor.subscribe?.gate).toEqual({ kind: "nameClaim", ...NAME_CLAIM })
    // The registration broadcast is the account's first sponsored batch, so it is where the
    // account initializes — the rail's BY_ANY leaf admits the setup call beside the broadcast.
    expect(sponsor.subscribe?.setupPubkey).toBe(SETUP_PUBKEY)
    expect(registrationGateWitness).not.toHaveBeenCalled()
  })

  it("leaves the broadcast rail's batch without a setup call once the account is initialized", async () => {
    const sponsor = await claimSponsorContext(
      manifestDeps("0xfpc4b", "0xacc4b", true),
      RAIL_REGISTRATION_BROADCAST,
    )

    expect(sponsor.subscribe?.gate).toEqual({ kind: "nameClaim", ...NAME_CLAIM })
    expect(sponsor.subscribe?.setupPubkey).toBeUndefined()
  })

  it("takes the registration message on the sponsored rail, and folds account setup in", async () => {
    const sponsor = await claimSponsorContext(manifestDeps("0xfpc5", "0xacc5"), RAIL_REGISTERED)

    expect(sponsor.railId).toBe(1)
    expect(sponsor.subscribe?.gate).toBe(REGISTRATION_GATE)
    expect(sponsor.subscribe?.setupPubkey).toBe(SETUP_PUBKEY)
    // The registration gate builds its own binding, so nothing reads the name-claim store for it.
    expect(buildClaimSubscribeWitness).not.toHaveBeenCalled()
  })

  it("leaves an initialized account's batch without a setup call", async () => {
    const sponsor = await claimSponsorContext(
      manifestDeps("0xfpc6", "0xacc6", true),
      RAIL_REGISTERED,
    )

    expect(sponsor.subscribe?.gate).toBe(REGISTRATION_GATE)
    expect(sponsor.subscribe?.setupPubkey).toBeUndefined()
  })

  it("fails naming the offered rails when the deployment has none under the declared name", async () => {
    await expect(claimSponsorContext(manifestDeps("0xfpc7", "0xacc7"), "airdrop")).rejects.toThrow(
      /no rail named "airdrop"/,
    )
  })
})

describe("the deployment generation a flow names decides which ClaimFPC it rides", () => {
  it("selects the named generation's FPC and hands its tuple to the gate", async () => {
    const deps = manifestDeps("0xfpcLive", "0xacc8")
    loadClaimFpcPolicyForTargets.mockResolvedValue({
      rail: railByName(DEPLOYED_RAILS as never, RAIL_REGISTERED),
      fpcAddress: address("0xfpcRetired"),
    })

    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED, { tuple: HISTORIC_TUPLE })

    expect(loadClaimFpcPolicyForTargets.mock.calls[0][2].map(String)).toEqual([
      HISTORIC_TUPLE.l2Token,
    ])
    expect(sponsor.fpcAddress.toString()).toBe("0xfpcRetired")
    expect(await registrationGateWitness.mock.calls[0][0].readTuple()).toBe(HISTORIC_TUPLE)
  })

  it("hands the current tuple to the gate when no generation is named", async () => {
    await claimSponsorContext(manifestDeps("0xfpc9", "0xacc9"), RAIL_REGISTERED)

    expect(loadClaimFpcPolicyForTargets).not.toHaveBeenCalled()
    expect(await registrationGateWitness.mock.calls[0][0].readTuple()).toBe(CURRENT_TUPLE)
  })

  it("refuses a retired rail whose gate this wallet can only satisfy on the current deployment", async () => {
    const deps = manifestDeps("0xfpcLive", "0xacc10")
    loadClaimFpcPolicyForTargets.mockResolvedValue({
      rail: railByName(DEPLOYED_RAILS as never, RAIL_REGISTRATION_BROADCAST),
      fpcAddress: address("0xfpcRetired"),
    })

    await expect(
      claimSponsorContext(deps, RAIL_REGISTRATION_BROADCAST, { tuple: HISTORIC_TUPLE }),
    ).rejects.toThrow(/gates on nameClaim/)
  })
})
