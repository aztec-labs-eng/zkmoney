// @vitest-environment node
/**
 * The context a sponsored batch rides: the rail its flow names, and the subscribe leg that opens
 * the rail's allowance while no account of the wallet holds its note.
 */
import { describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  // The PXE and node seam: each asks the fake the wallet carries.
  registerSponsorFpc: async ({ pxe }: FakeWallet, sponsor: ClaimSponsorContext) => {
    pxe.register(sponsor.fpcAddress)
    return sponsor.fpcArtifact
  },
  hasClaimFpcAllowance: async (
    { pxe }: FakeWallet,
    fpc: AztecAddress,
    _artifact: unknown,
    user: AztecAddress,
    railId: number,
  ) => pxe.hasAllowance(fpc, user, railId),
  readClaimFpcIdentityCatalog: async ({ node }: FakeWallet) => node.identityCatalog,
  findRegistrationMessage: async (_inbox: unknown, node: FakeWallet["node"]) =>
    node.registrationMessage,
}))

import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { NameClaimResponse } from "@obsidion/core/types"
import {
  claimSponsorContext,
  claimSponsorRail,
  createNameClaims,
  createSubscriptionChecks,
  deriveBootstrapKey,
  deriveBootstrapScalar,
  memoryBackend,
  memoryStore,
  noteSubscribed,
  openDatabase,
  pageSponsors,
  signNameClaim,
  type ClaimSponsorDeps,
  type NameClaimRecord,
} from "@obsidion/front-core"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import {
  RAIL_REGISTERED,
  RAIL_REGISTRATION,
  RAIL_VOUCHER,
  bootstrapKeyProof,
  nameClaimNonce,
  parseClaimFpcConfig,
  railByName,
  type ClaimSponsorContext,
  type ObsidionAccount,
  type RegistrationMessage,
} from "@obsidion/sdk"
import { getContractAddress, toBytes, toHex, zeroAddress, zeroHash, type Hex } from "viem"
import { claimFpcConfig } from "../../support/claimFpcConfig"
import { fakeReads } from "../../support/fakeReads"
import { testQuery } from "../../support/query"

const L1_CHAIN_ID = 11155111
const ROLLUP_VERSION = 3
const HEAD = 9_000n
const PORTAL = `0x${"99".repeat(20)}`
const INBOX = `0x${"2a".repeat(20)}`
const ROLLUP = `0x${"2b".repeat(20)}`
const REGISTRY = `0x${"12".repeat(20)}`
const METADATA_REGISTRY = `0x${"13".repeat(20)}`
const ACCOUNT_FACTORY = `0x${"14".repeat(20)}` as const
const NAME_PORTAL = `0x${"44".repeat(20)}`
const NAME_HASH: Hex = `0x${"33".repeat(31)}34`
const TAG = "taga"
const TUPLE = {
  registry: REGISTRY,
  accountFactory: ACCOUNT_FACTORY,
  namePortal: NAME_PORTAL,
  ensDomain: "zk.money",
}
const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
/** The L2 address every NamePortal message of the profile names. */
const NAME_PORTAL_RECIPIENT = AztecAddress.fromNumberUnsafe(0x7ec)

/** What the deployment's record publishes of its ClaimFPC. */
const { config, rails } = parseClaimFpcConfig(claimFpcConfig)
const ARTIFACT = { name: "ClaimFPC" }
const contractService = {
  getContractRecord: async () => ({ address: FPC, meta: { config: claimFpcConfig } }),
  getArtifactForContract: async () => ARTIFACT,
}

/** The session's unlocked keys: its own account signs with their provider. */
const SECRET = new Fr(0x5eedn)
const SESSION_PROVIDER = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
const BOOTSTRAP = deriveBootstrapKey(SECRET).address
/** The L1 account of the wallet's bootstrap key: the one the Registry names. */
const OXIDE_ACCOUNT = predictAccountAddressLocally(ACCOUNT_FACTORY, BOOTSTRAP)

function account(address: number, provider: object) {
  const at = AztecAddress.fromNumberUnsafe(address)
  return { getAddress: () => at, getAuthProvider: () => provider } as unknown as ObsidionAccount
}
const addressOf = (of: ObsidionAccount) => of.getAddress().toString()

/** The session's own account. */
const OWN = account(0xacc1, SESSION_PROVIDER)
/** An account of the wallet that another session's passkey signs for: the one a rotation left. */
const PREVIOUS = account(0xacc2, {})

const DEADLINE = 4102444800n
/** The r and s of the domain owner's signature, which a recovery byte follows. */
const R_S = `${"11".repeat(32)}${"22".repeat(32)}`

/** An account service that signs over the nonce it is asked for. */
const accountService = {
  signDomain: async ({ nonce }: { nonce: Hex }): Promise<NameClaimResponse> => ({
    signature: `0x${R_S}1b`,
    nonce: BigInt(nonce).toString(),
    deadline: DEADLINE.toString(),
    hold: { deadline: DEADLINE.toString() },
  }),
}

/** The NameClaim the wallet asks for `of`, as the Registry logs it and the session saves it. */
async function claimFor(of: ObsidionAccount): Promise<NameClaimRecord> {
  const { signature, nonce, deadline } = await signNameClaim(
    accountService,
    SECRET,
    addressOf(of),
    {
      nameHash: NAME_HASH,
      userAddress: OXIDE_ACCOUNT,
    },
  )
  return { address: addressOf(of), handle: TAG, nameHash: NAME_HASH, signature, nonce, deadline }
}
/** The claim the wallet's name was registered with, for the session's own account. */
const CLAIM = await claimFor(OWN)

/** The NamePortal's message about the wallet's name, as the Inbox scan finds it once imported. */
const MESSAGE: RegistrationMessage = {
  leafIndex: 9n,
  messageHash: new Fr(0x5151n),
  status: "ready",
}
/** The registration gate's witness for that message, the wallet's name and its bootstrap key. */
const REGISTRATION_GATE = {
  kind: "registration",
  nameHash: toBytes(NAME_HASH),
  ...bootstrapKeyProof(deriveBootstrapScalar(SECRET)),
  leafIndex: new Fr(MESSAGE.leafIndex),
}

const same = (a: unknown, b: string) => String(a).toLowerCase() === b.toLowerCase()

/**
 * The L1 the wallet reads, by contract and function: the profile's portal, the NamePortal and the
 * account factory the ClaimFPC pins, and the Registry with its account records.
 */
function fakeL1() {
  /** What the Registry holds for the wallet's L1 account; nothing until `register`. */
  let name: Hex = zeroHash
  let recordNames: string | undefined
  let claims: { blockNumber: bigint; args: Record<string, unknown> }[] = []
  const contracts: Record<string, Record<string, (args: readonly unknown[]) => unknown>> = {
    [PORTAL]: {
      ROLLUP_VERSION: () => BigInt(ROLLUP_VERSION),
      ROLLUP: () => ROLLUP,
      INBOX: () => INBOX,
    },
    [NAME_PORTAL]: { NAME_REGISTRY: () => REGISTRY },
    [ACCOUNT_FACTORY]: {
      implementation: () => getContractAddress({ from: ACCOUNT_FACTORY, nonce: 1n }),
      predictAccountAddress: ([bootstrap]) =>
        same(bootstrap, BOOTSTRAP) ? OXIDE_ACCOUNT : zeroAddress,
    },
    [REGISTRY]: {
      nameOf: ([owner]) => (same(owner, OXIDE_ACCOUNT) ? name : zeroHash),
      accountMetadataRegistry: () => METADATA_REGISTRY,
    },
    [METADATA_REGISTRY]: {
      hasUserRecord: ([owner]) => same(owner, OXIDE_ACCOUNT) && recordNames !== undefined,
      getUserRecord: () => ({ l2Address: recordNames, rollupVersion: BigInt(ROLLUP_VERSION) }),
    },
  }
  return {
    /**
     * Registers the wallet's name with `claim`: the Registry holds it for the wallet's L1 account
     * and logs the claim, and the account's record names `to`.
     */
    register(to: ObsidionAccount, claim = CLAIM) {
      name = NAME_HASH
      recordNames = addressOf(to)
      claims = [
        {
          blockNumber: HEAD - 500n,
          args: {
            owner: OXIDE_ACCOUNT,
            nameHash: claim.nameHash,
            nonce: BigInt(claim.nonce),
            deadline: BigInt(claim.deadline),
            signature: claim.signature,
          },
        },
      ]
    },
    getChainId: async () => L1_CHAIN_ID,
    getBlockNumber: async () => HEAD,
    async readContract(call: { address: string; functionName: string; args?: readonly unknown[] }) {
      const answer = contracts[call.address.toLowerCase()]?.[call.functionName]
      if (!answer) throw new Error(`no ${call.functionName} at ${call.address}`)
      return answer(call.args ?? [])
    },
    async getLogs(filter: {
      address: string
      args: { owner: string; nameHash: string }
      fromBlock: bigint
      toBlock: bigint
    }) {
      if (!same(filter.address, REGISTRY) || !same(filter.args.owner, OXIDE_ACCOUNT)) return []
      return claims.filter(
        ({ blockNumber, args }) =>
          same(args.nameHash, filter.args.nameHash) &&
          blockNumber >= filter.fromBlock &&
          blockNumber <= filter.toBlock,
      )
    },
  }
}

/** The PXE as the allowance read uses it: it answers for a ClaimFPC only once it is registered. */
function fakePxe() {
  const registered = new Set<string>()
  const notes = new Set<string>()
  const unread = new Set<string>()
  const noteOf = (fpc: AztecAddress, user: AztecAddress, railId: number) =>
    `${fpc.toString()}|${user.toString()}|${railId}`
  return {
    register: (fpc: AztecAddress) => void registered.add(fpc.toString()),
    holds: (fpc: AztecAddress) => registered.has(fpc.toString()),
    /** Gives `holder` the allowance note of the rail named `rail`. */
    mint: (holder: ObsidionAccount, rail: string) =>
      void notes.add(noteOf(FPC, holder.getAddress(), railByName(rails, rail).railId)),
    /** Fails every later read of `holder`'s notes. */
    blind: (holder: ObsidionAccount) => void unread.add(addressOf(holder)),
    async hasAllowance(fpc: AztecAddress, user: AztecAddress, railId: number) {
      if (!registered.has(fpc.toString())) throw new Error("the PXE holds no instance of the FPC")
      if (unread.has(user.toString())) throw new Error("the PXE cannot read the account's notes")
      return notes.has(noteOf(fpc, user, railId))
    },
  }
}

function fakeWallet() {
  return {
    pxe: fakePxe(),
    node: {
      /** The identity each published ClaimFPC's config pins. */
      identityCatalog: [
        {
          fpcAddress: FPC.toString(),
          accountFactory: ACCOUNT_FACTORY,
          implementation: getContractAddress({ from: ACCOUNT_FACTORY, nonce: 1n }),
          namePortal: NAME_PORTAL,
        },
      ],
      /** What the Inbox scan finds for the wallet's name; nothing until the portal sends it. */
      registrationMessage: undefined as RegistrationMessage | undefined,
    },
    atAnchor: async <T>(read: () => Promise<T>) => ({ value: await read(), anchorBlock: 0 }),
    getNodeIdentity: async () => ({ l1ChainId: L1_CHAIN_ID, rollupVersion: ROLLUP_VERSION }),
    /** The session's keys build its own account. */
    createObsidionAccount: async () => OWN,
  }
}
type FakeWallet = ReturnType<typeof fakeWallet>

const depsOf = (session: object, wallet: FakeWallet, acting: ObsidionAccount) =>
  ({ session, wallet, account: acting, contractService } as unknown as ClaimSponsorDeps)

interface Batch {
  acting: ObsidionAccount
  /** The account the wallet names as the payer, when it is not the acting account. */
  named?: ObsidionAccount
  locked?: boolean
}

function world({ acting, named, locked = false }: Batch) {
  const l1 = fakeL1()
  const wallet = fakeWallet()
  const session = {
    auth: {
      sessionKeys: async () =>
        locked ? undefined : { secretKey: SECRET, authProvider: SESSION_PROVIDER },
      // No device record names a payer, so the page's sponsors answer the acting account.
      accountRecord: async () => undefined,
    },
    page: {
      config: { l1ChainId: L1_CHAIN_ID, oxideProfile: { portal: PORTAL } },
      chain: fakeReads({
        l1Client: () => l1,
        oxideTuple: async () => TUPLE,
        oxideEnv: async () => ({
          tuple: TUPLE,
          env: { namePortalRecipient: NAME_PORTAL_RECIPIENT.toString() },
        }),
        retiredRollupSources: async () => [],
        manifestDeployments: async () => [],
      }),
      sponsors: named
        ? { ...pageSponsors(), accounts: async () => ({ payer: named, acting }) }
        : pageSponsors(),
    },
    subscriptionChecks: createSubscriptionChecks(testQuery(), memoryStore(0).readonly),
    nameClaims: createNameClaims({ db: openDatabase(memoryBackend()) }),
    identity: memoryStore({ value: { handle: TAG } }).readonly,
  }
  return { l1, wallet, session, deps: depsOf(session, wallet, acting) }
}
type World = ReturnType<typeof world>

/** The wallet's name is registered to `to`, and the rollup has imported the portal's message. */
function registered(w: World, to: ObsidionAccount) {
  w.l1.register(to)
  w.wallet.node.registrationMessage = MESSAGE
}

/** Who pays a context's batch, and whether the batch opens the allowance. */
const legs = ({ payer, subscribe }: ClaimSponsorContext) => ({
  payer: payer?.toString(),
  opens: subscribe !== undefined,
})

/** A NameClaim gate's witness as hex, with the nonce its `r` gives the gate for `OWN`. */
async function nameClaimLeg({ subscribe }: ClaimSponsorContext) {
  const gate = subscribe?.gate
  if (gate?.kind !== "nameClaim") return gate
  return {
    nameHash: toHex(gate.nameHash),
    account: toHex(gate.account),
    nonce: BigInt(toHex(await nameClaimNonce(OWN.getAddress(), gate.r))).toString(),
    deadline: toHex(gate.deadline),
    claimSig: toHex(gate.claimSig),
  }
}
/** The NameClaim gate's witness for `CLAIM`. */
const NAME_CLAIM_LEG = {
  nameHash: NAME_HASH,
  account: OXIDE_ACCOUNT.toLowerCase(),
  nonce: CLAIM.nonce,
  deadline: toHex(DEADLINE, { size: 32 }),
  claimSig: `0x${R_S}`,
}

/** Who a batch that opens an allowance acts for, and the account that pays it when another. */
const OPENERS: [string, ObsidionAccount, ObsidionAccount | undefined][] = [
  ["the acting account the session signs for", OWN, undefined],
  [
    "the session's own account, which then pays, when another session signs for the acting one",
    PREVIOUS,
    OWN,
  ],
]

describe("the rail a flow names", () => {
  it("rides a rail with no gate as the deployment publishes it, asking the session for no key", async () => {
    const { deps } = world({ acting: OWN, locked: true })

    expect(await claimSponsorContext(deps, RAIL_VOUCHER)).toEqual({
      ...railByName(rails, RAIL_VOUCHER),
      config,
      fpcAddress: FPC,
      fpcArtifact: ARTIFACT,
    })
  })

  it.each<[string, (deps: ClaimSponsorDeps) => Promise<unknown>]>([
    ["a batch whose user is no account", (deps) => claimSponsorRail(deps, RAIL_VOUCHER)],
    ["a batch on a rail with no gate", (deps) => claimSponsorContext(deps, RAIL_VOUCHER)],
  ])("registers the ClaimFPC in the PXE for %s", async (_, build) => {
    const { deps, wallet } = world({ acting: OWN, locked: true })

    await build(deps)

    expect(wallet.pxe.holds(FPC)).toBe(true)
  })

  it("registers the ClaimFPC in the PXE for a batch that rides a remembered note", async () => {
    const w = world({ acting: OWN })
    w.wallet.pxe.mint(OWN, RAIL_REGISTERED)
    await claimSponsorContext(w.deps, RAIL_REGISTERED)
    // A rebuilt wallet's PXE holds neither the FPC nor the note; the session remembers the note.
    const rebuilt = fakeWallet()

    const sponsor = await claimSponsorContext(depsOf(w.session, rebuilt, OWN), RAIL_REGISTERED)

    expect(legs(sponsor)).toEqual({ payer: undefined, opens: false })
    expect(rebuilt.pxe.holds(FPC)).toBe(true)
  })

  it("opens a rail's allowance for an account that holds only another rail's note", async () => {
    const w = world({ acting: OWN })
    registered(w, OWN)
    w.wallet.pxe.mint(OWN, RAIL_REGISTRATION)

    expect(legs(await claimSponsorContext(w.deps, RAIL_REGISTRATION)).opens).toBe(false)
    expect(legs(await claimSponsorContext(w.deps, RAIL_REGISTERED)).opens).toBe(true)
  })
})

describe("opening the registered rail's allowance", () => {
  it.each(OPENERS)(
    "is for %s, with the NamePortal's message and a proof of the bootstrap key",
    async (_, acting, pays) => {
      const w = world({ acting })
      registered(w, OWN)

      const sponsor = await claimSponsorContext(w.deps, RAIL_REGISTERED)

      expect(sponsor.payer?.toString()).toBe(pays && addressOf(pays))
      expect(sponsor.subscribe).toEqual({ gate: REGISTRATION_GATE })
    },
  )

  it("is for the acting account when the payer the wallet names holds no note either", async () => {
    const w = world({ acting: OWN, named: PREVIOUS })
    registered(w, OWN)

    expect(legs(await claimSponsorContext(w.deps, RAIL_REGISTERED))).toEqual({
      payer: undefined,
      opens: true,
    })
  })

  it.each(OPENERS)("once its subscribe is noted, rides the note of %s", async (_, acting, pays) => {
    const w = world({ acting })
    registered(w, OWN)

    noteSubscribed(w.deps, await claimSponsorContext(w.deps, RAIL_REGISTERED))
    // The noted subscribe answers for the opener: a read of its note would fail the batch.
    w.wallet.pxe.blind(OWN)

    expect(legs(await claimSponsorContext(w.deps, RAIL_REGISTERED))).toEqual({
      payer: pays && addressOf(pays),
      opens: false,
    })
  })

  it.each<[string, (w: World) => void, object]>([
    ["no name is registered for the wallet's key", () => {}, { pending: "message" }],
    [
      "the rollup has not imported the NamePortal's message",
      (w) => w.l1.register(OWN),
      { pending: "import", messageHash: MESSAGE.messageHash.toString() },
    ],
  ])("fails as a pending registration while %s", async (_, given, data) => {
    const w = world({ acting: OWN })
    given(w)
    w.wallet.node.registrationMessage = { ...MESSAGE, status: "pending" }

    await expect(claimSponsorContext(w.deps, RAIL_REGISTERED)).rejects.toMatchObject({
      code: "registration.pending",
      data,
    })
  })

  it("fails as an outdated account when the name's record names another L2 address", async () => {
    const w = world({ acting: OWN })
    registered(w, account(0xacc3, {}))

    await expect(claimSponsorContext(w.deps, RAIL_REGISTERED)).rejects.toMatchObject({
      code: "account.outdated",
      cause: { code: "identity.unverified" },
    })
  })
})

describe("opening the registration rail's allowance", () => {
  it.each(OPENERS)(
    "is for %s, with the NameClaim the session saved and the r that gives its nonce",
    async (_, acting, pays) => {
      const w = world({ acting })
      await w.session.nameClaims.put(CLAIM)

      const sponsor = await claimSponsorContext(w.deps, RAIL_REGISTRATION)

      expect(sponsor.payer?.toString()).toBe(pays && addressOf(pays))
      expect(await nameClaimLeg(sponsor)).toEqual(NAME_CLAIM_LEG)
    },
  )

  it.each(OPENERS)(
    "is for %s, with the NameClaim the Registry logged, which the session then holds",
    async (_, acting, pays) => {
      const w = world({ acting })
      w.l1.register(OWN)

      const sponsor = await claimSponsorContext(w.deps, RAIL_REGISTRATION)

      expect(sponsor.payer?.toString()).toBe(pays && addressOf(pays))
      expect(await nameClaimLeg(sponsor)).toEqual(NAME_CLAIM_LEG)
      expect(await w.session.nameClaims.get(addressOf(OWN))).toEqual(CLAIM)
    },
  )
})

describe("a rail whose gate the wallet holds no witness for", () => {
  it.each<[string, string, (w: World) => unknown]>([
    ["the account never claimed a name", RAIL_REGISTRATION, () => {}],
    [
      "the Registry's claim was made for another account of the wallet",
      RAIL_REGISTRATION,
      async (w) => w.l1.register(OWN, await claimFor(PREVIOUS)),
    ],
  ])("is ridden with no subscribe leg when %s", async (_, rail, given) => {
    const w = world({ acting: OWN })
    await given(w)

    expect(legs(await claimSponsorContext(w.deps, rail))).toEqual({
      payer: undefined,
      opens: false,
    })
  })
})
