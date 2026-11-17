// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { fakeReads } from "../../support/fakeReads"

const { claimSponsorRail, hasClaimFpcSubscription } = vi.hoisted(() => ({
  claimSponsorRail: vi.fn(),
  hasClaimFpcSubscription: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  claimFpcPolicySponsorsAnyCall: () => true,
  claimSponsorRail,
  hasClaimFpcSubscription,
}))
const { collectOnboardingKeys, buildClaimSubscribeWitness } = vi.hoisted(() => ({
  collectOnboardingKeys: vi.fn(),
  buildClaimSubscribeWitness: vi.fn(),
}))
vi.mock("../../../src/session/account", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/session/account")>()),
  collectOnboardingKeys,
}))
vi.mock("../../../src/features/registration/registrationDeps", () => ({
  buildClaimSubscribeWitness,
}))

import type { OxideEnvTuple } from "@obsidion/core/types"
import { railByName } from "@obsidion/sdk"
import { claimSponsorContext } from "../../../src/features/registration/claimSponsorship"
import {
  RAIL_REGISTRATION_BROADCAST,
  RAIL_REGISTERED,
} from "../../../src/features/registration/rails"
import { closeSession } from "../../../src/session/session"
import { openTestSession } from "../../support/session"
import { seedDeviceKeys } from "../../support/page"
import { selfPayingSession } from "../../support/sponsors"

const tuple = (version: string, fpcBeneficiary: string) =>
  ({ version, fpcBeneficiary, l2Token: "0x" + "01".repeat(32) } as unknown as OxideEnvTuple)
const CURRENT_TUPLE = tuple("v7", `0x${"a2".repeat(32)}`)
const HISTORIC_TUPLE = tuple("v6", `0x${"a1".repeat(32)}`)
const POLICY = { root: "0xpolicy" }
const REGISTERED = { name: "ClaimFPC:registered" }
/** The deployment's second rail: what the wallet's declared name resolves to. */
const SPONSORED_RAIL = { railId: 1, name: RAIL_REGISTERED, gate: "nameClaim", policy: POLICY }

const address = (s: string) => ({ toString: () => s } as never)

/** `rail` on the ClaimFPC at `fpc`, registered in the PXE as the sdk registers it. */
const onInstance = (rail: { railId: number; gate: string; policy: unknown }, fpc: string) => ({
  sponsor: {
    fpcAddress: address(fpc),
    fpcArtifact: REGISTERED,
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  },
  rail,
})

const session = selfPayingSession(fakeReads({ oxideTuple: async () => CURRENT_TUPLE }))
function deps(fpc: string, account: string) {
  claimSponsorRail.mockResolvedValue(onInstance(SPONSORED_RAIL, fpc))
  return {
    session,
    wallet: { pxe: {}, node: {} },
    account: { getAddress: () => address(account) },
    contractService: {},
  } as never
}

describe("claimSponsorContext", () => {
  it("registers the FPC before reading its subscription utility", async () => {
    const order: string[] = []
    claimSponsorRail.mockImplementation(async () => {
      order.push("register")
      return onInstance(
        SPONSORED_RAIL,
        "0x00000000000000000000000000000000000000000000000000000000000001f5",
      )
    })
    hasClaimFpcSubscription.mockImplementation(async () => {
      order.push("read")
      return true
    })

    const sponsor = await claimSponsorContext(
      {
        session,
        wallet: { pxe: {}, node: {} },
        account: { getAddress: () => address("0xacc1") },
        contractService: {},
      } as never,
      RAIL_REGISTERED,
    )

    // A read against an unregistered FPC throws, which would fail every sponsored batch on a device
    // whose PXE never held the FPC.
    expect(order).toEqual(["register", "read"])
    // The read runs against the registered artifact.
    expect(hasClaimFpcSubscription.mock.calls[0][2]).toBe(REGISTERED)
    expect(sponsor.fpcArtifact).toBe(REGISTERED)
    expect(sponsor.subscribe).toBeUndefined()
  })

  it("registers on every sponsored op, including one riding the memoized answer", async () => {
    claimSponsorRail.mockReset()
    hasClaimFpcSubscription.mockReset()
    hasClaimFpcSubscription.mockResolvedValue(true)

    await claimSponsorContext(
      deps("0x00000000000000000000000000000000000000000000000000000000000001f7", "0xacc2"),
      RAIL_REGISTERED,
    )
    await claimSponsorContext(
      deps("0x00000000000000000000000000000000000000000000000000000000000001f7", "0xacc2"),
      RAIL_REGISTERED,
    )

    // The FPC's entrypoint needs the instance in the PXE whichever leg the batch rides, so
    // registration is per op; only the chain answer is memoized.
    expect(claimSponsorRail).toHaveBeenCalledTimes(2)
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

afterEach(closeSession)

async function manifestDeps(fpc: string, account: string) {
  vi.clearAllMocks()
  claimSponsorRail.mockImplementation(
    async (_wallet: unknown, _service: unknown, name: string, at?: string) =>
      onInstance(railByName(DEPLOYED_RAILS as never, name), at ?? fpc),
  )
  hasClaimFpcSubscription.mockResolvedValue(false)
  await seedDeviceKeys({ storageId: "a1" })
  const session = openTestSession({ primed: { tuple: CURRENT_TUPLE } })
  await session.nameClaims.put({
    address: account,
    handle: "taga",
    signature: "0xsig",
    nonce: "1",
    deadline: "2",
    nameHash: "0xnode",
  })
  collectOnboardingKeys.mockResolvedValue({ secretKey: "0xmsk", pubkeyHex: "0xpub" })
  buildClaimSubscribeWitness.mockResolvedValue(NAME_CLAIM)
  return {
    session,
    wallet: { pxe: {}, node: {} },
    account: { getAddress: () => address(account) },
    contractService: {},
  } as never
}

describe("the rail a flow declares decides what its subscribe leg carries", () => {
  it("mints a NameClaim witness on the broadcast rail, and nothing else", async () => {
    const sponsor = await claimSponsorContext(
      await manifestDeps(
        "0x00000000000000000000000000000000000000000000000000000000000001f8",
        "0xacc4",
      ),
      RAIL_REGISTRATION_BROADCAST,
    )

    expect(sponsor.railId).toBe(0)
    expect(sponsor.policy).toBe(STRICT_POLICY)
    // The subscribe leg is the gate witness alone: the batch carries no account call.
    expect(sponsor.subscribe).toEqual({ gate: { kind: "nameClaim", ...NAME_CLAIM } })
  })
})

describe("the deployment generation a flow names decides which ClaimFPC it rides", () => {
  it("asks for the ClaimFPC the named deployment's fpcBeneficiary names, else the current one", async () => {
    const deps = await manifestDeps(
      "0x00000000000000000000000000000000000000000000000000000000000001fb",
      "0xacc8",
    )
    hasClaimFpcSubscription.mockResolvedValue(true)

    const pinned = await claimSponsorContext(deps, RAIL_REGISTERED, { tuple: HISTORIC_TUPLE })
    await claimSponsorContext(deps, RAIL_REGISTERED)

    expect(claimSponsorRail.mock.calls.map((call) => call[3])).toEqual([
      HISTORIC_TUPLE.fpcBeneficiary,
      undefined,
    ])
    expect(pinned.fpcAddress.toString()).toBe(HISTORIC_TUPLE.fpcBeneficiary)
  })

  it("refuses a generation whose manifest entry names no ClaimFPC", async () => {
    const nameless = { version: "v6" } as unknown as OxideEnvTuple
    await expect(
      claimSponsorContext(
        await manifestDeps(
          "0x00000000000000000000000000000000000000000000000000000000000001fd",
          "0xacc11",
        ),
        RAIL_REGISTERED,
        { tuple: nameless },
      ),
    ).rejects.toThrow(/lacks fpcBeneficiary/)
    expect(claimSponsorRail).not.toHaveBeenCalled()
  })

  it("refuses a retired rail whose gate this wallet can only satisfy on the current deployment", async () => {
    const deps = await manifestDeps(
      "0x00000000000000000000000000000000000000000000000000000000000001fb",
      "0xacc10",
    )

    await expect(
      claimSponsorContext(deps, RAIL_REGISTRATION_BROADCAST, { tuple: HISTORIC_TUPLE }),
    ).rejects.toThrow(/gates on nameClaim/)
  })
})
