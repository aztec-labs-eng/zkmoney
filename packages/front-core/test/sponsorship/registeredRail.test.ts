// @vitest-environment node
/**
 * Which ClaimFPC a registered account's batch rides, and what its subscribe leg carries. An account
 * the session does not own (a rotated wallet's previous account moving its funds) cannot mint, so
 * it rides a note it already holds, on the current instance or on one the profile has since retired.
 * An account it owns mints from the NamePortal's message on an instance its name's generation binds.
 */
import { describe, expect, it, vi } from "vitest"

const {
  claimSponsorRail,
  hasClaimFpcSubscription,
  findRegistrationMessage,
  readPortalChainIdentity,
  registrationInbox,
} = vi.hoisted(() => ({
  claimSponsorRail: vi.fn(),
  hasClaimFpcSubscription: vi.fn(),
  findRegistrationMessage: vi.fn(),
  readPortalChainIdentity: vi.fn(),
  registrationInbox: vi.fn(),
}))
async function sdkMock(importOriginal: () => Promise<typeof import("@obsidion/sdk")>) {
  return {
    ...(await importOriginal()),
    claimSponsorRail,
    hasClaimFpcSubscription,
    findRegistrationMessage,
    readPortalChainIdentity,
    registrationInbox,
  }
}
vi.mock("@obsidion/sdk", sdkMock) // debt-check-ignore: the rail picker takes no ClaimFPC seam; moved with it from web-wallet's claimSponsorship tests

import { Fr } from "@aztec-labs/aztec.js/fields"
import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import { bootstrapKeyProof, KIND_BY_ANY } from "@obsidion/sdk"
import { getContractAddress, type Address } from "viem"
import { registeredRailSponsor } from "../../src/core/sponsorship/registeredRail"
import { createSubscriptionChecks } from "../../src/core/sponsorship/subscriptions"
import { queries } from "../../src/engine/runtime/query"
import { memoryStore } from "../../src/engine/store/store"
import { deriveBootstrapScalar } from "../../src/oxide/oxideAccountKeys"
import { UnverifiedOxideIdentityError } from "../../src/oxide/oxideIdentityGeneration"

const TUPLE = { l2Token: `0x${"01".repeat(32)}` }
const CURRENT = `0x${"00".repeat(31)}a1`
const RETIRED = `0x${"00".repeat(31)}a2`
const OLDER = `0x${"00".repeat(31)}a3`
const ACTING = "0xacting"
const PAYER = "0xpayer"
const RAIL_NAME = "registered"

/** A rail that pays for any call. */
const OPEN = { witnesses: [{ entry: { kind: KIND_BY_ANY } }] }
/** A rail that pays for no call on this deployment. */
const CLOSED = { witnesses: [] }
const rail = (policy: unknown) => ({ railId: 1, name: RAIL_NAME, gate: "registration", policy })
const address = (s: string) => ({ toString: () => s })
const onInstance = (fpc: string, policy: unknown = OPEN) => ({
  sponsor: { fpcAddress: address(fpc), fpcArtifact: {}, railId: 1, gate: "registration", policy },
  rail: rail(policy),
})

/** The session's master secret per account: the acting account's, else another's. */
const SECRET = new Fr(0xb00751n)
const PAYER_SECRET = new Fr(0xb00752n)
const NAME_HASH = `0x${"ab".repeat(32)}`
const REGISTRY = "0x00000000000000000000000000000000000000f2" as Address
const FACTORY = "0x00000000000000000000000000000000000000c1" as Address
const NAME_PORTAL = "0x00000000000000000000000000000000000000e1" as Address
const ROLLUP = "7"
const REGISTRATION_MESSAGE = { leafIndex: 9n, messageHash: new Fr(0x5151n), status: "ready" }

/** Where the identity path starts once the session's keys are in hand. */
const IDENTITY_PATH = new Error("identity path")
/** The session refusing keys for an account its signer does not sign for. */
const NOT_OWNED = new Error("session changed")

interface Case {
  /** The accounts holding the rail's note, per instance. */
  notes?: Record<string, string[]>
  retired?: { address: string; policy?: unknown }[]
  /** Whether the session's keys sign for the acting account. */
  owned?: boolean
  /** The payer the account record names, when it is not the acting account. */
  payer?: string
  /** The L2 address the name's L1 record names; the acting account's unless set. */
  recordNames?: string
  /** The generations the account's name sits under: the current instance's, then the retired one's. */
  generations?: string[]
  /** The batch's deployment, when it is pinned to one. */
  tuple?: typeof TUPLE
  /** The instance the batch was loaded on: the current one unless set. */
  at?: string
}

/** One subscription cache per case: a held answer is memoized per (account, instance, rail). */
function setup({
  notes = {},
  retired = [],
  owned = false,
  payer,
  recordNames = ACTING,
  generations = [CURRENT],
  tuple,
  at = CURRENT,
}: Case) {
  vi.clearAllMocks()
  const policies = new Map<string, unknown>([
    [CURRENT, OPEN],
    ...retired.map(({ address, policy }) => [address, policy ?? OPEN] as const),
  ])
  claimSponsorRail.mockImplementation(async (_wallet, _service, _name, at: string) =>
    onInstance(at, policies.get(at.toLowerCase())),
  )
  hasClaimFpcSubscription.mockImplementation(
    async (_wallet, fpc: { toString(): string }, _artifact, user: { toString(): string }) =>
      (notes[fpc.toString().toLowerCase()] ?? []).includes(user.toString()),
  )
  readPortalChainIdentity.mockResolvedValue({ inboxAddress: "0x" + "22".repeat(20) })
  registrationInbox.mockReturnValue({})
  findRegistrationMessage.mockResolvedValue(REGISTRATION_MESSAGE)
  const getContractRecord = vi.fn(async () => ({
    address: address(CURRENT),
    meta: { retired: retired.map(({ address }) => ({ address, policyManifest: {} })) },
  }))
  const acting = { getAddress: () => address(ACTING) }
  const payerAccount = payer ? { getAddress: () => address(payer) } : acting
  const keys = vi.fn(async (account: typeof acting) => {
    if (!owned) throw NOT_OWNED
    return { secretKey: account === acting ? SECRET : PAYER_SECRET, pubkeyHex: "0xpub" }
  })
  const deps = {
    wallet: {
      pxe: {},
      node: {},
      getNodeIdentity: async () => ({ l1ChainId: 31337, rollupVersion: Number(ROLLUP) }),
    },
    contractService: { getContractRecord },
    subscriptionChecks: createSubscriptionChecks(
      queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    ),
    accounts: async () => ({ payer: payerAccount, acting }),
    ownsAccount: async () => owned,
    keys,
    generations: async () => ({
      reader: {
        readNamePortalRegistry: async () => REGISTRY,
        readFactoryImplementation: async (factory: Address) =>
          getContractAddress({ from: factory, nonce: 1n }),
        readNameOf: async () => NAME_HASH,
        readAccountMetadataRegistry: async () => REGISTRY,
        readUserRecord: async () => ({ l2Address: recordNames, rollupVersion: BigInt(ROLLUP) }),
      },
      registry: REGISTRY,
      rollupVersion: ROLLUP,
      catalog: generations.map((fpcAddress) => ({
        fpcAddress,
        accountFactory: FACTORY,
        namePortal: NAME_PORTAL,
        rollupVersion: ROLLUP,
      })),
    }),
    token: async () => TUPLE.l2Token,
    gateChain: () => ({
      publicClient: {},
      portal: "0x" + "99".repeat(20),
      l1ChainId: 31337,
      scanFloor: async () => undefined,
    }),
  }
  const { sponsor, rail } = onInstance(at, policies.get(at) ?? OPEN)
  const ctx = {
    sponsor,
    rail,
    railName: RAIL_NAME,
    tuple,
    accounts: { payer: payerAccount, acting },
  }
  return {
    pick: () => registeredRailSponsor(deps as never, ctx as never),
    getContractRecord,
    keys,
    acting,
  }
}

const lower = (value: unknown) => String(value).toLowerCase()

/** The instances asked whether an account holds the note, in order. */
const asked = () => hasClaimFpcSubscription.mock.calls.map(([, fpc]) => lower(fpc))

describe("an account the session does not own", () => {
  it("rides the retired instance on which it holds the note", async () => {
    const { pick } = setup({ notes: { [RETIRED]: [ACTING] }, retired: [{ address: RETIRED }] })

    const sponsor = await pick()

    expect(sponsor.fpcAddress.toString()).toBe(RETIRED)
    expect(sponsor.subscribe).toBeUndefined()
    expect(sponsor.payer).toBeUndefined()
    expect(asked()).toEqual([CURRENT, RETIRED])
    // The batch's entrypoint needs the instance it rides in the PXE.
    expect(claimSponsorRail.mock.calls.map(([, , , at]) => lower(at))).toContain(RETIRED)
  })

  it("rides the current instance without reading the profile's record when its note is there", async () => {
    const { pick, getContractRecord } = setup({
      notes: { [CURRENT]: [ACTING] },
      retired: [{ address: RETIRED }],
    })

    const sponsor = await pick()

    expect(sponsor.fpcAddress.toString()).toBe(CURRENT)
    expect(asked()).toEqual([CURRENT])
    expect(getContractRecord).not.toHaveBeenCalled()
  })

  it("fails as the session's refusal when no published instance holds its note", async () => {
    const { pick } = setup({ retired: [{ address: RETIRED }] })

    await expect(pick()).rejects.toBe(NOT_OWNED)
    expect(asked()).toEqual([CURRENT, RETIRED])
  })

  it("rides the first published retired instance when more than one holds its note", async () => {
    const { pick } = setup({
      notes: { [RETIRED]: [ACTING], [OLDER]: [ACTING] },
      retired: [{ address: RETIRED }, { address: OLDER }],
    })

    const sponsor = await pick()

    expect(sponsor.fpcAddress.toString()).toBe(RETIRED)
    expect(asked()).toEqual([CURRENT, RETIRED])
  })

  it("skips a retired instance whose rail pays for no call on this deployment", async () => {
    const { pick } = setup({
      notes: { [RETIRED]: [ACTING], [OLDER]: [ACTING] },
      retired: [{ address: RETIRED, policy: CLOSED }, { address: OLDER }],
    })

    const sponsor = await pick()

    expect(sponsor.fpcAddress.toString()).toBe(OLDER)
    expect(asked()).toEqual([CURRENT, OLDER])
  })

  it("asks only the pinned instance of a batch on a named deployment", async () => {
    const { pick, getContractRecord } = setup({
      notes: { [RETIRED]: [ACTING] },
      retired: [{ address: RETIRED }],
      tuple: TUPLE,
    })

    await expect(pick()).rejects.toBe(NOT_OWNED)
    expect(asked()).toEqual([CURRENT])
    expect(getContractRecord).not.toHaveBeenCalled()
  })

  it("fails the batch when a retired instance's note cannot be read", async () => {
    const { pick } = setup({ retired: [{ address: RETIRED }] })
    hasClaimFpcSubscription.mockImplementation(async (_wallet, fpc: { toString(): string }) => {
      if (fpc.toString().toLowerCase() === RETIRED) throw new Error("node timeout")
      return false
    })

    await expect(pick()).rejects.toMatchObject({ code: "sponsorship.unconfirmed" })
  })
})

describe("an account the session owns", () => {
  it("takes the identity path without reading the profile's record", async () => {
    const { pick, getContractRecord, keys } = setup({
      notes: { [RETIRED]: [ACTING] },
      retired: [{ address: RETIRED }],
      owned: true,
    })
    keys.mockRejectedValueOnce(IDENTITY_PATH)

    await expect(pick()).rejects.toBe(IDENTITY_PATH)
    expect(asked()).toEqual([CURRENT])
    expect(getContractRecord).not.toHaveBeenCalled()
  })

  it("builds the registration witness from the acting account's keys, not the payer's", async () => {
    const { pick } = setup({ owned: true, payer: PAYER })

    const sponsor = await pick()

    expect(sponsor.subscribe?.gate).toEqual({
      kind: "registration",
      leafIndex: new Fr(REGISTRATION_MESSAGE.leafIndex),
      nameHash: Uint8Array.from(Buffer.from(NAME_HASH.slice(2), "hex")),
      ...bootstrapKeyProof(deriveBootstrapScalar(SECRET)),
    })
  })

  it("fails when the subscription read fails, before the identity check", async () => {
    const { pick, keys } = setup({ owned: true })
    hasClaimFpcSubscription.mockRejectedValue(new Error("node timeout"))

    await expect(pick()).rejects.toMatchObject({ code: "sponsorship.unconfirmed" })
    expect(keys).not.toHaveBeenCalled()
    expect(findRegistrationMessage).not.toHaveBeenCalled()
  })

  it("asks the gate of the instance the batch is pinned to", async () => {
    const { pick } = setup({
      owned: true,
      generations: [CURRENT, RETIRED],
      retired: [{ address: RETIRED }],
      tuple: TUPLE,
      at: RETIRED,
    })

    const sponsor = await pick()

    expect(sponsor.fpcAddress.toString()).toBe(RETIRED)
    expect(findRegistrationMessage.mock.calls.map(([, , target]) => lower(target.fpc))).toEqual([
      RETIRED,
    ])
  })

  it("asks the current instance's gate first when no deployment is named", async () => {
    const { pick } = setup({
      owned: true,
      generations: [RETIRED, CURRENT],
      retired: [{ address: RETIRED }],
    })

    const sponsor = await pick()

    expect(sponsor.fpcAddress.toString()).toBe(CURRENT)
    expect(findRegistrationMessage.mock.calls.map(([, , target]) => lower(target.fpc))).toEqual([
      CURRENT,
    ])
  })
})

describe("an account the name's record has moved past", () => {
  it("fails the sponsored action as outdated, the identity error as its cause", async () => {
    const { pick } = setup({ owned: true, recordNames: `0x${"55".repeat(32)}` })

    const failed = await pick().then(
      () => undefined,
      (err: unknown) => err,
    )

    expect(failed).toBeInstanceOf(WalletError)
    expect(failed).toMatchObject({ code: "account.outdated" })
    expect((failed as WalletError).cause).toBeInstanceOf(UnverifiedOxideIdentityError)
  })
})
