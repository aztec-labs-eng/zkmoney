// @vitest-environment node
/**
 * The ClaimFPC an account's batch rides on the rail a flow declares, and the subscribe leg the
 * rail's gate takes. A NameClaim gate mints from the claim the session saved, else from the one the
 * Registry logged against the OxideAccount the device key predicts; a registration gate is
 * `registeredRailSponsor`'s.
 */
import { describe, expect, it, vi } from "vitest"

const { claimSponsorRail, hasClaimFpcSubscription } = vi.hoisted(() => ({
  claimSponsorRail: vi.fn(),
  hasClaimFpcSubscription: vi.fn(),
}))
async function sdkMock(importOriginal: () => Promise<typeof import("@obsidion/sdk")>) {
  return { ...(await importOriginal()), claimSponsorRail, hasClaimFpcSubscription }
}
vi.mock("@obsidion/sdk", sdkMock) // debt-check-ignore: the rail loader takes no ClaimFPC seam; moved with it from web-wallet's claimSponsorContext tests

import { Fr } from "@aztec-labs/aztec.js/fields"
import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { KIND_BY_ANY, railByName } from "@obsidion/sdk"
import { toBytes, toHex, type Address, type Hex } from "viem"
import { accountRailSponsor, type AccountRailDeps } from "../../src/core/sponsorship/accountRail"
import {
  RAIL_REGISTERED,
  RAIL_REGISTRATION_BROADCAST,
  RAIL_VOUCHER,
} from "../../src/core/sponsorship/rails"
import { createSubscriptionChecks } from "../../src/core/sponsorship/subscriptions"
import { composeWireNameHash } from "../../src/core/services/wireDomain"
import type { NameClaimRecord } from "../../src/engine/account/nameClaims"
import { queries } from "../../src/engine/runtime/query"
import { memoryStore } from "../../src/engine/store/store"
import { metadataMigrationBinding } from "../../src/oxide/metadataMigrationBinding"
import { deriveBootstrapKey } from "../../src/oxide/oxideAccountKeys"

const ENS_DOMAIN = "zk.test"
const REGISTRY = "0x00000000000000000000000000000000000000f2" as Address
const FACTORY = "0x00000000000000000000000000000000000000c1" as Address
const OXIDE_ACCOUNT = "0x00000000000000000000000000000000000000a7" as Address
const tuple = (version: string, fpcBeneficiary: string) =>
  ({
    version,
    fpcBeneficiary,
    l2Token: `0x${"01".repeat(32)}`,
    ensDomain: ENS_DOMAIN,
    registry: REGISTRY,
    accountFactory: FACTORY,
  } as unknown as OxideEnvTuple)
const CURRENT_TUPLE = tuple("v7", `0x${"a2".repeat(32)}`)
const HISTORIC_TUPLE = tuple("v6", `0x${"a1".repeat(32)}`)
const CURRENT_FPC = `0x${"00".repeat(31)}f8`

/** A rail that pays for any call. */
const OPEN = { witnesses: [{ entry: { kind: KIND_BY_ANY } }] }
const STRICT = { witnesses: [] }
/** The shipped deployment: the one-shot broadcast rail, the refilling product rail, the voucher. */
const DEPLOYED_RAILS = [
  { railId: 0, name: RAIL_REGISTRATION_BROADCAST, gate: "nameClaim", policy: STRICT },
  { railId: 1, name: RAIL_REGISTERED, gate: "registration", policy: OPEN },
  { railId: 2, name: RAIL_VOUCHER, gate: "none", policy: OPEN },
]
const REGISTERED_ARTIFACT = { name: "ClaimFPC:registered" }

const address = (s: string) => ({ toString: () => s })
/** `rail` on the ClaimFPC at `fpc`, registered in the PXE as the sdk registers it. */
const onInstance = (rail: { railId: number; gate: string; policy: unknown }, fpc: string) => ({
  sponsor: {
    fpcAddress: address(fpc),
    fpcArtifact: REGISTERED_ARTIFACT,
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  },
  rail,
})

const SECRET = new Fr(0xc1a1n)
const ACTING = `0x${"0a".repeat(32)}`
const acting = { getAddress: () => address(ACTING) } as never
const NODE = `0x${"ab".repeat(32)}` as Hex
const SIGNATURE = `0x${"11".repeat(64)}1b` as Hex
const SAVED: NameClaimRecord = {
  address: ACTING,
  handle: "taga",
  nameHash: NODE,
  signature: SIGNATURE,
  nonce: "1",
  deadline: "2",
}
const LOGGED = {
  nameHash: `0x${"cd".repeat(32)}` as Hex,
  nonce: 7n,
  deadline: 9n,
  signature: SIGNATURE,
}
/** Where the registered rail's path starts once it needs an identity. */
const REGISTRATION_PATH = new Error("registration path")

interface Case {
  /** The accounts holding the rail's note. */
  notes?: string[]
  saved?: NameClaimRecord
  /** Whether the Registry names a node for the predicted OxideAccount. */
  claimed?: boolean
}

/** One subscription cache and one L1 per case. */
function setup({ notes = [], saved, claimed = true }: Case = {}) {
  vi.clearAllMocks()
  claimSponsorRail.mockImplementation(
    async (_wallet: unknown, _service: unknown, name: string, at?: string) =>
      onInstance(railByName(DEPLOYED_RAILS as never, name), at ?? CURRENT_FPC),
  )
  hasClaimFpcSubscription.mockImplementation(
    async (_wallet, _fpc, _artifact, user: { toString(): string }) =>
      notes.includes(user.toString()),
  )
  const claims = new Map<string, NameClaimRecord>(saved ? [[saved.address, saved]] : [])
  const l1 = {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
      functionName === "predictAccountAddress" ? OXIDE_ACCOUNT : claimed ? LOGGED.nameHash : "0x00",
    ),
    getBlockNumber: vi.fn(async () => 100n),
    getLogs: vi.fn(async ({ args }: { args: { owner: string } }) =>
      args.owner === OXIDE_ACCOUNT ? [{ args: LOGGED }] : [],
    ),
  }
  const deps: AccountRailDeps = {
    wallet: { pxe: {}, node: {} } as never,
    contractService: {} as never,
    subscriptionChecks: createSubscriptionChecks(
      queries({
        pace: createPace({ signalled: false }),
        visible: memoryStore(true).readonly,
        now: () => 0,
      }),
    ),
    accounts: async () => ({ payer: acting, acting }),
    ownsAccount: async () => true,
    keys: async () => ({ secretKey: SECRET, pubkeyHex: "0xpub" }),
    generations: async () => {
      throw REGISTRATION_PATH
    },
    token: async () => CURRENT_TUPLE.l2Token,
    tuple: async () => CURRENT_TUPLE,
    gateChain: () => {
      throw REGISTRATION_PATH
    },
    l1Client: () => l1 as never,
    nameClaims: {
      get: async (at) => claims.get(at),
      put: async (record) => void claims.set(record.address, record),
    },
    tag: () => "taga",
  }
  return { deps, claims, l1 }
}

/** The witness a NameClaim gate verifies for this account: its binding plus the signed claim. */
async function nameClaimGate(nameHash: Hex, claim: { nonce: bigint; deadline: bigint }) {
  return {
    kind: "nameClaim",
    ...(await metadataMigrationBinding(SECRET, ACTING as Hex, nameHash)),
    nonce: toBytes(toHex(claim.nonce, { size: 32 })),
    deadline: toBytes(toHex(claim.deadline, { size: 32 })),
    claimSig: toBytes(SIGNATURE).slice(0, 64),
  }
}

describe("accountRailSponsor", () => {
  it("registers the FPC before reading its subscription utility", async () => {
    const { deps } = setup({ notes: [ACTING] })
    const order: string[] = []
    claimSponsorRail.mockImplementationOnce(async () => {
      order.push("register")
      return onInstance(DEPLOYED_RAILS[0], CURRENT_FPC)
    })
    hasClaimFpcSubscription.mockImplementationOnce(async () => {
      order.push("read")
      return true
    })

    const sponsor = await accountRailSponsor(deps, RAIL_REGISTRATION_BROADCAST)

    // A read against an unregistered FPC throws, which would fail every sponsored batch on a device
    // whose PXE never held the FPC.
    expect(order).toEqual(["register", "read"])
    // The read runs against the registered artifact.
    expect(hasClaimFpcSubscription.mock.calls[0][2]).toBe(REGISTERED_ARTIFACT)
    expect(sponsor.fpcArtifact).toBe(REGISTERED_ARTIFACT)
    expect(sponsor.subscribe).toBeUndefined()
  })

  it("registers on every sponsored op, including one riding the memoized answer", async () => {
    const { deps } = setup({ notes: [ACTING] })

    await accountRailSponsor(deps, RAIL_REGISTRATION_BROADCAST)
    await accountRailSponsor(deps, RAIL_REGISTRATION_BROADCAST)

    // The FPC's entrypoint needs the instance in the PXE whichever leg the batch rides, so
    // registration is per op; only the chain answer is memoized.
    expect(claimSponsorRail).toHaveBeenCalledTimes(2)
    expect(hasClaimFpcSubscription).toHaveBeenCalledTimes(1)
  })
})

describe("the rail a flow declares decides what its subscribe leg carries", () => {
  it("mints the NameClaim the session saved on the broadcast rail, and nothing else", async () => {
    const { deps, l1 } = setup({ saved: SAVED })

    const sponsor = await accountRailSponsor(deps, RAIL_REGISTRATION_BROADCAST)

    expect(sponsor.railId).toBe(0)
    expect(sponsor.policy).toBe(STRICT)
    // The subscribe leg is the gate witness alone: the batch carries no account call.
    expect(sponsor.subscribe).toEqual({
      gate: await nameClaimGate(NODE, { nonce: 1n, deadline: 2n }),
    })
    expect(l1.readContract).not.toHaveBeenCalled()
  })

  it("composes the node from the saved tag when the claim predates recovery", async () => {
    const { deps } = setup({ saved: { ...SAVED, handle: "Taga", nameHash: undefined } })

    const sponsor = await accountRailSponsor(deps, RAIL_REGISTRATION_BROADCAST)

    const node = composeWireNameHash("taga", ENS_DOMAIN)
    expect(sponsor.subscribe).toEqual({
      gate: await nameClaimGate(node, { nonce: 1n, deadline: 2n }),
    })
  })

  it("rebuilds the NameClaim from the Registry's log when none is saved, and saves it", async () => {
    const { deps, claims, l1 } = setup()

    const sponsor = await accountRailSponsor(deps, RAIL_REGISTRATION_BROADCAST)

    expect(sponsor.subscribe).toEqual({ gate: await nameClaimGate(LOGGED.nameHash, LOGGED) })
    // The device key predicts the OxideAccount, and the Registry's log against it is the claim.
    expect(l1.readContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: FACTORY,
        functionName: "predictAccountAddress",
        args: [deriveBootstrapKey(SECRET).address],
      }),
    )
    expect(l1.getLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        address: REGISTRY,
        args: expect.objectContaining({ owner: OXIDE_ACCOUNT }),
      }),
    )
    expect(claims.get(ACTING)).toEqual({
      address: ACTING,
      handle: "taga",
      nameHash: LOGGED.nameHash,
      signature: SIGNATURE,
      nonce: "7",
      deadline: "9",
    })
  })

  it("carries no leg for an account that never claimed a name", async () => {
    const { deps, claims, l1 } = setup({ claimed: false })

    const sponsor = await accountRailSponsor(deps, RAIL_REGISTRATION_BROADCAST)

    expect(sponsor.subscribe).toBeUndefined()
    expect(l1.getLogs).not.toHaveBeenCalled()
    expect(claims.size).toBe(0)
  })

  it("never subscribes on a rail with no gate", async () => {
    const { deps, l1 } = setup({ saved: SAVED })

    const sponsor = await accountRailSponsor(deps, RAIL_VOUCHER)

    expect(sponsor.railId).toBe(2)
    expect(sponsor.subscribe).toBeUndefined()
    expect(l1.readContract).not.toHaveBeenCalled()
  })

  it("leaves a registration gate's leg to the registered rail", async () => {
    const { deps } = setup({ saved: SAVED })

    await expect(accountRailSponsor(deps, RAIL_REGISTERED)).rejects.toBe(REGISTRATION_PATH)
  })
})

describe("the deployment generation a flow names decides which ClaimFPC it rides", () => {
  it("asks for the ClaimFPC the named deployment's fpcBeneficiary names, else the current one", async () => {
    const { deps } = setup({ notes: [ACTING] })

    const pinned = await accountRailSponsor(deps, RAIL_REGISTERED, { tuple: HISTORIC_TUPLE })
    await accountRailSponsor(deps, RAIL_REGISTERED)

    expect(claimSponsorRail.mock.calls.map((call) => call[3])).toEqual([
      HISTORIC_TUPLE.fpcBeneficiary,
      undefined,
    ])
    expect(pinned.fpcAddress.toString()).toBe(HISTORIC_TUPLE.fpcBeneficiary)
  })

  it("refuses a generation whose manifest entry names no ClaimFPC", async () => {
    const { deps } = setup()
    const nameless = { version: "v6" } as unknown as OxideEnvTuple

    await expect(accountRailSponsor(deps, RAIL_REGISTERED, { tuple: nameless })).rejects.toThrow(
      /lacks fpcBeneficiary/,
    )
    expect(claimSponsorRail).not.toHaveBeenCalled()
  })

  it("refuses a retired rail whose gate this wallet can only satisfy on the current deployment", async () => {
    const { deps } = setup({ saved: SAVED })

    await expect(
      accountRailSponsor(deps, RAIL_REGISTRATION_BROADCAST, { tuple: HISTORIC_TUPLE }),
    ).rejects.toThrow(/gates on nameClaim/)
  })
})
