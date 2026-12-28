// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * A ticket claim's batch carries its registration's broadcast. The address's ledger job holds the
 * batch's hash from the send on and lands unfunded, so the funding owes it again, and the broadcast
 * that then requests the sweep reuses the payload the session signed. The session runs the ledger's
 * own Task, which leaves the job alone while the page sends and takes it up once the send ends.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  getAddress,
  keccak256,
  parseUnits,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  deriveNameClaimR,
  fixed,
  TxInFlightError,
  type PendingRegistrationRecord,
  type RegistrationBroadcastPayload,
  type SessionDeps,
} from "@obsidion/front-core"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { DEPLOY_AND_SWEEP_SELECTOR } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  ClaimBatchFullError,
  nameClaimNonce,
  RAIL_REGISTRATION_SWEEP,
  RECOVERY_LOG_FIELDS,
} from "@obsidion/sdk"
import {
  registrationBroadcastPayload,
  type RegistrationBroadcastStores,
  type RegistrationRebuildFront,
} from "@obsidion/wallet-features/flows/broadcasts/registrationExecutor"
import { claimSponsoredLink } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import { pageSessionDeps, type Page } from "../../../../src/app/sessionDeps"
import { activeNamespace, switchSession } from "../../../../src/session/session"
import { EXECUTOR, EXECUTOR_TUPLE } from "../../../support/executor"
import { assignReads } from "../../../support/fakeReads"
import { feeRowTable } from "../../../support/feeRowTable"
import {
  closeTestSession,
  openedTestSession,
  seedDeviceKeys,
  testAuth,
  testCore,
} from "../../../support/page"
import {
  L2_ADDRESS,
  pendingRecord,
  seedRegistration,
  seedRegistrationRail,
  SIPA,
  storedRegistration,
  ticketBoundTerms,
} from "../../../support/registrationFixtures"
import {
  relayContracts,
  relayL1,
  relaySponsor,
  relayWallet,
  TX_HASH,
} from "../../../support/relayBatches"
import { openTestSession, sessionPage } from "../../../support/session"
import { viewedSipaDeposit } from "../../../support/sipaDeposits"
import { sendLikeTheWallet, type WalletSendOptions } from "../../../support/submitBoundary"
import { OXIDE_WITHDRAWER, portalDomain, releaseNode } from "../../../support/releaseReads"

const L2_TX = `0x${"0a".repeat(32)}` as Hex
const ROLLUP = `0x${"7a".repeat(20)}`
const PORTAL = `0x${"70".repeat(20)}`
const FACTORY = `0x${"fa".repeat(20)}` as Address
const REGISTRY = `0x${"c0".repeat(20)}` as Address
const TUPLE = {
  ...EXECUTOR_TUPLE,
  version: "v6",
  gitSha: "",
  timestamp: "2026-10-14T00:00:00.000Z",
  deployedAt: "2026-10-14T00:00:00.000Z",
  portal: PORTAL,
  feeToken: EXECUTOR_TUPLE.token,
  l2Token: `0x${"11".repeat(32)}`,
  enclaveUrl: "https://enclave.example/rpc",
  pcr0: "",
  rollupVersion: "1",
  oxideWithdrawer: OXIDE_WITHDRAWER,
  ensDomain: "zk.money",
  registry: REGISTRY,
  registrationSIPAFactory: FACTORY,
  forwardingTable: `0x${"fb".repeat(20)}`,
  relayExecutor: `0x${"e1".repeat(20)}`,
} as OxideEnvTuple
const USER = AztecAddress.fromStringUnsafe(L2_ADDRESS)
/** The account's master secret, which the nonce of its claim derives from. */
const SECRET = new Fr(123n)
const CLAIM_R = deriveNameClaimR(SECRET, pendingRecord().nameHash as Hex, 0)
const CLAIM_NONCE = BigInt(toHex(await nameClaimNonce(USER, CLAIM_R)))
const REGISTRATION_DATA: Hex = "0x1234"
/** What the session signed for the address, on a claim that outlives every test: 2100-01-01. */
const PAYLOAD: RegistrationBroadcastPayload = {
  sipaAddress: SIPA,
  sipaArgs: {
    implementation: `0x${"1c".repeat(20)}`,
    intentHash: keccak256(REGISTRATION_DATA),
    recoveryCommitment: `0x${"03".repeat(32)}`,
    resweepable: false,
  },
  registrationData: REGISTRATION_DATA,
  consentSig: "0x0c",
  bootstrap: `0x${"44".repeat(20)}`,
  domainAuth: { nonce: CLAIM_NONCE, deadline: 4_102_444_800n, signature: "0x0d" },
  signedTerms: { fee: 0n, minDeposit: 0n, nonce: 0n, deadline: 0n, signature: "0x" },
  r1Install: {
    keys: [
      {
        key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
        metadata: `0x${"ab".repeat(16)}`,
      },
    ],
    signature: "0x0e",
  },
  recipient: L2_ADDRESS,
  sharedSecretSalt: `0x${"09".repeat(32)}`,
  recovery: [
    {
      tag: new Fr(5n),
      payload: Array.from({ length: RECOVERY_LOG_FIELDS }, (_, i) => new Fr(BigInt(i + 1))),
    },
  ],
}
/** The voucher rail a funding claim rides. */
const VOUCHER = relaySponsor({ railId: 2 })
/** The registration rail the address's own broadcast rides. */
const REGISTRATION = relaySponsor({ railId: 0 })
/** The rail a deposit receipt opens for the sweep. */
const SWEEP = relaySponsor({
  railId: 4,
  relay: { target: FACTORY, selector: DEPLOY_AND_SWEEP_SELECTOR },
  maxRelayLifetime: 3_600n,
})
/** A front whose rebuild fails the case: a later broadcast sends the payload the session signed. */
const NO_REBUILD = {
  askRules: {},
  detectionDeps: async () => {
    throw new Error("rebuilt the payload")
  },
} as unknown as RegistrationRebuildFront

/** The claim's send, which each case drives across the wallet's submit boundary. */
const claim = vi.hoisted(() => ({ send: vi.fn() }))
/** The sdk, its link service replaced by one whose send is `claim.send`. */
async function sdkWithLinkFakes(importOriginal: <T>() => Promise<T>) {
  return {
    ...(await importOriginal<object>()),
    PaylinkService: class {
      sync_note = async () => ({
        amount: parseUnits("120", 18),
        tokenAddress: { toString: () => TUPLE.l2Token },
      })
      claimSponsoredPaylink = claim.send
    },
    decodePaylinkInline: (fragment: string) => ({
      paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
      secret: { toString: () => fragment, toBuffer: () => new Uint8Array(32) },
      classId: { toString: () => "0x1234" },
      chainId: 31337,
      rollupVersion: 1,
    }),
    // The link's voucher still pays for one claim.
    paylinkVoucherUses: async () => 1,
  }
}
vi.mock("@obsidion/sdk", sdkWithLinkFakes) // debt-check-ignore: fakes the sdk's link service, which the claim builds for itself; not a wallet module

/** What the node says of every hash asked of it. */
type Receipt = { status: TxStatus; blockNumber?: number }
const INCLUDED: Receipt = { status: TxStatus.CHECKPOINTED, blockNumber: 9 }
/** A hash the node does not hold, as one still on its way to it reads. */
const UNKNOWN: Receipt = { status: TxStatus.DROPPED }
type SendTx = (payload: unknown, options: { onTxHash?: (hash: string) => Promise<void> }) => unknown

/**
 * Opens the namespace's session on `page` with the address ledger's Task as its only feature Task:
 * the Task the session's `holdBroadcast` holds off. `openTestSession` then finds this session open.
 */
function openLedgerSession(page: Page): void {
  const sessions = pageSessionDeps(page)
  switchSession(activeNamespace(testCore().device), {
    ...sessions,
    open: (namespace, handoff) => {
      const deps = sessions.open(namespace, handoff)
      const features: SessionDeps["features"] = (core) => {
        const built = deps.features(core)
        return { ...built, tasks: built.tasks.filter((task) => task.name === "sipaBroadcasts") }
      }
      return { ...deps, features }
    },
  })
}

/**
 * A ticket signup whose address no broadcast published yet, on the session that signed for it.
 * `sendTx` stands in for the wallet's own send, which carries the address's broadcast alone.
 * `over`: the record's other fields. `minter`: the factory that minted its address.
 */
async function ticketSignup({
  sendTx,
  over = {},
  minter = FACTORY,
}: { sendTx?: SendTx; over?: Partial<PendingRegistrationRecord>; minter?: Address } = {}) {
  await seedDeviceKeys({ storageId: "a1" })
  const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
  const node: { receipt: Receipt } = { receipt: { status: TxStatus.PENDING } }
  const { wallet, sent } = relayWallet({
    node: releaseNode({ getTxReceipt: async () => node.receipt }),
    createObsidionAccount: async () => ({
      getAddress: () => USER,
      getAuthProvider: () => authProvider,
    }),
    ...(sendTx && { sendTx }),
  })
  // Unlocked: the claim and the ledger read the same keys.
  const auth = Object.assign(testAuth(), {
    sessionKeys: async () => ({ secretKey: SECRET, authProvider }),
  })
  // The wallet is ready from the start, so the ledger's Task runs.
  const page = sessionPage(auth, {
    wallet: fixed("wallet", wallet),
    contractService: fixed("contractService", relayContracts as never),
  })
  const l1 = relayL1(SIPA as Address)
  assignReads(page.chain, {
    oxideTuple: async () => TUPLE,
    feeTokenBridgeTuple: async () => TUPLE,
    multiStepExecutor: async () => EXECUTOR,
    portalDomain: async () => portalDomain(PORTAL),
    sipaDeploymentTable: () => feeRowTable(TUPLE, ["registration"]),
    l1Client: () => l1.client,
  })
  openLedgerSession({
    ...page,
    sponsors: {
      ...page.sponsors,
      rail: async (_: unknown, name: string) =>
        ({ sponsor: name === RAIL_REGISTRATION_SWEEP ? SWEEP : VOUCHER } as never),
      context: async () => REGISTRATION,
    },
  })
  const session = openTestSession({
    wallet,
    contractService: relayContracts,
    account: { getAddress: () => USER },
    token: { fetchTokenInformation: async () => ({ symbol: "DAI", decimals: 18 }) },
    teeSigner: {},
    auth,
    // The passkey a rebuild signs for.
    accountRecord: {
      get: async () => ({ signKeyConfig: { webauthnData: { credentialId: "cred" } } }),
    },
  }) as unknown as ReturnType<typeof openTestSession> & RegistrationBroadcastStores
  const registration = pendingRecord({ broadcast: false, terms: ticketBoundTerms(), ...over })
  await seedRegistration(registration)
  await seedRegistrationRail(registration, {
    phase: "broadcast",
    observedFrom: "1",
    heldBalance: "0",
    // What the ledger matches the address's `SIPA` event by, when it asks whether one landed.
    origin: {
      protocol: "factory",
      sipaFactory: minter,
      implementation: PAYLOAD.sipaArgs.implementation,
      intentHash: PAYLOAD.sipaArgs.intentHash,
      resweepable: false,
      recoveryAccount: registration.account as Address,
      recoveryCommitment: PAYLOAD.sipaArgs.recoveryCommitment,
      accountFactory: `0x${"af".repeat(20)}`,
      forwardingTable: TUPLE.forwardingTable as Address,
    },
  })
  session.registrationPayloads.set(SIPA, PAYLOAD)
  session.milestones.mark("firstBalance")
  return {
    wallet,
    /** The batches the wallet sent itself: the address's own broadcasts. */
    sent,
    session,
    registration,
    /** The node's answer for every hash: pending until a case says otherwise. */
    node,
    /** L1 as the claim's batch reads it: the address holds nothing until a case funds it. */
    l1,
    claim: () =>
      claimSponsoredLink({ rollupAddress: ROLLUP, session } as never, "frag", undefined, {
        fundRegistration: true,
      }),
  }
}

/** The address's ledger job, as the session's views read it. */
const job = () => viewedSipaDeposit(SIPA)?.broadcast

/** One pass of the ledger's Task over the open session, begun now and run to its end. */
const ledgerPass = () => {
  const session = openedTestSession()!
  return session.wake(session.tasks.sipaBroadcasts)
}

/** The claim's batch across the wallet's submit boundary; `settle` is how its send ends. */
const batchSend =
  (settle: () => unknown = () => {}) =>
  async (_params: unknown, _sponsor: unknown, options: WalletSendOptions) => {
    await sendLikeTheWallet(options, L2_TX, () => {})
    await settle()
    return L2_TX
  }
const unanswered = () => {
  throw new Error("the node never answered")
}

afterEach(async () => {
  vi.unstubAllGlobals()
  claim.send.mockReset()
  await closeTestSession()
})

describe("a ticket claim whose batch carries its registration's broadcast", () => {
  it("holds the batch's hash on the ledger before the node takes it, and lands the broadcast unfunded", async () => {
    const signup = await ticketSignup()
    let atNode: ReturnType<typeof job>
    claim.send.mockImplementationOnce(
      async (_params: unknown, _sponsor: unknown, options: WalletSendOptions) => {
        await sendLikeTheWallet(options, L2_TX, () => (atNode = job()))
        return L2_TX
      },
    )

    expect(await signup.claim()).toBe(L2_TX)

    expect(atNode).toMatchObject({ kind: "registration", state: "sent" })
    expect(await signup.session.operations.get(atNode!.operationId!)).toMatchObject({
      txHash: L2_TX,
    })
    expect(job()).toMatchObject({
      kind: "registration",
      source: { type: "registration", account: signup.registration.account },
      state: "landed",
    })
    // Unfunded: the funding owes the broadcast again, and that one requests the sweep.
    expect(job()?.fundedAt).toBeUndefined()
    expect((await storedRegistration())?.broadcast).toBe(true)
  })

  it("keeps the payload it sent for the broadcast that requests the sweep", async () => {
    const signup = await ticketSignup()
    claim.send.mockImplementationOnce(batchSend())
    await signup.claim()

    const record = (await storedRegistration())!
    expect(
      await registrationBroadcastPayload(signup.wallet, NO_REBUILD, record, signup.session),
    ).toMatchObject({ payload: PAYLOAD })
  })

  it("leaves a batch whose outcome is unknown to the ledger, under its hash", async () => {
    const signup = await ticketSignup()
    claim.send.mockImplementationOnce(batchSend(unanswered))

    await expect(signup.claim()).rejects.toBeInstanceOf(TxInFlightError)

    expect(job()).toMatchObject({ kind: "registration", state: "sent" })
    expect(job()?.fundedAt).toBeUndefined()
    expect(await signup.session.operations.get(job()!.operationId!)).toMatchObject({
      txHash: L2_TX,
    })
    expect((await storedRegistration())?.broadcast).toBe(false)
  })

  it("publishes the address in a tx of its own first when the batch has no room", async () => {
    const signup = await ticketSignup()
    claim.send
      .mockRejectedValueOnce(new ClaimBatchFullError("no room for the broadcast"))
      .mockImplementationOnce(batchSend())

    expect(await signup.claim()).toBe(L2_TX)

    expect(signup.sent).toHaveLength(1)
    expect(job()).toMatchObject({ kind: "registration", state: "landed" })
    expect(job()?.fundedAt).toBeUndefined()
    expect((await storedRegistration())?.broadcast).toBe(true)
    // The claim that follows carries the burn alone.
    expect(claim.send.mock.calls[1]?.[2]).not.toHaveProperty("broadcasts")
  })

  it("owes nothing on the ledger when the batch fails before its hash", async () => {
    const signup = await ticketSignup()
    claim.send.mockRejectedValueOnce(new WalletError("passkey.relatedOrigin"))

    await expect(signup.claim()).rejects.toMatchObject({ code: "passkey.relatedOrigin" })

    expect(job()).toBeUndefined()
    expect((await storedRegistration())?.broadcast).toBe(false)
  })
})

describe("a ticket claim at an address another deployment's factory minted", () => {
  const OTHER = `0x${"0f".repeat(20)}` as Address
  /** The address the deployment's factory predicts for the registration. */
  const MOVED = `0x${"d7".repeat(20)}` as Address
  /** L1 as the deployment answers it: its controller sweeps from its factory, which mints `MOVED`. */
  const DEPLOYMENT = {
    tuple: TUPLE,
    env: {
      registry: REGISTRY,
      factory: `0x${"af".repeat(20)}`,
      ensDomain: TUPLE.ensDomain,
      resolverOperator: `0x${"e0".repeat(20)}`,
      rollupVersion: 1n,
      l1ChainId: 1,
      feeToken: TUPLE.token,
      namePortalRecipient: `0x${"00".repeat(32)}`,
    },
    publicClient: {
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "predictSIPA"
          ? MOVED
          : functionName === "predictAccountAddress"
          ? pendingRecord().account
          : functionName === "isRegistrationFactory"
          ? true
          : REGISTRY,
    } as unknown as PublicClient,
  }
  /** Where the session's burns pay. */
  const burns = async (session: ReturnType<typeof openTestSession>) =>
    (await session.withdrawals.all()).map(({ recipient }) => recipient)

  it("refuses one already published, before anything is burned", async () => {
    const { session, claim: tap } = await ticketSignup({ over: { broadcast: true }, minter: OTHER })

    await expect(tap()).rejects.toMatchObject({ code: "deposit.addressRetired" })

    expect(claim.send).not.toHaveBeenCalled()
    expect(await burns(session)).toEqual([])
  })

  it("moves one not published yet to the deployment's address, which the next claim pays", async () => {
    const { session, l1, claim: tap } = await ticketSignup({ minter: OTHER })
    assignReads(session.page.chain, { oxideEnv: () => DEPLOYMENT })
    l1.predicted = MOVED
    // An earlier page signed for the address, so this one rebuilds what publishes it.
    session.registrationPayloads.clear()

    await expect(tap()).rejects.toMatchObject({ code: "registration.fundingUnpublished" })

    expect(claim.send).not.toHaveBeenCalled()
    expect(await burns(session)).toEqual([])
    expect(await storedRegistration()).toMatchObject({ phase: "replaced" })
    expect(await storedRegistration(MOVED)).toMatchObject({ phase: "awaiting_deposit" })

    session.registrationPayloads.set(MOVED, { ...PAYLOAD, sipaAddress: MOVED })
    claim.send.mockImplementationOnce(batchSend())
    expect(await tap()).toBe(L2_TX)
    expect(await burns(session)).toEqual([getAddress(MOVED)])
  })
})

describe("the address ledger's Task beside a ticket claim that publishes its address", () => {
  it("decides nothing of a batch the page is sending, whose hash the node does not hold yet", async () => {
    const signup = await ticketSignup()
    signup.node.receipt = UNKNOWN
    let whileSending: ReturnType<typeof job>
    claim.send.mockImplementationOnce(
      batchSend(async () => {
        await ledgerPass()
        whileSending = job()
      }),
    )

    expect(await signup.claim()).toBe(L2_TX)

    expect(whileSending).toMatchObject({ kind: "registration", state: "sent" })
    expect(job()).toMatchObject({ kind: "registration", state: "landed" })
  })

  it("decides nothing of the address's own tx while the page is sending it", async () => {
    let whileSending: ReturnType<typeof job>
    const signup = await ticketSignup({
      sendTx: async (_payload, options) => {
        await options.onTxHash?.(TX_HASH)
        await ledgerPass()
        whileSending = job()
        return { receipt: { txHash: { toString: () => TX_HASH } } }
      },
    })
    signup.node.receipt = UNKNOWN
    claim.send
      .mockRejectedValueOnce(new ClaimBatchFullError("no room for the broadcast"))
      .mockImplementationOnce(batchSend())

    expect(await signup.claim()).toBe(L2_TX)

    expect(whileSending).toMatchObject({ kind: "registration", state: "sent" })
    expect(job()).toMatchObject({ kind: "registration", state: "landed" })
  })

  it("decides a batch whose send failed after its hash, once the page stops sending", async () => {
    const signup = await ticketSignup()
    signup.node.receipt = INCLUDED
    claim.send.mockImplementationOnce(batchSend(unanswered))

    await expect(signup.claim()).rejects.toBeInstanceOf(TxInFlightError)
    await ledgerPass()

    expect(job()).toMatchObject({ kind: "registration", state: "landed" })
    expect((await storedRegistration())?.broadcast).toBe(true)
  })

  it("decides the address's own tx, sent alone for a full batch, when that send's outcome is unknown", async () => {
    const signup = await ticketSignup({
      sendTx: async (_payload, options) => {
        await options.onTxHash?.(TX_HASH)
        unanswered()
      },
    })
    signup.node.receipt = INCLUDED
    claim.send
      .mockRejectedValueOnce(new ClaimBatchFullError("no room for the broadcast"))
      .mockImplementationOnce(batchSend())

    // The claim goes on to its burn only once the ledger read the address's tx as included.
    expect(await signup.claim()).toBe(L2_TX)

    expect(job()).toMatchObject({ kind: "registration", state: "landed" })
    expect((await storedRegistration())?.broadcast).toBe(true)
  })

  it.each([
    { published: "in its batch", full: false, batches: 1 },
    { published: "in a tx of its own", full: true, batches: 2 },
  ])(
    "sends the broadcast the funding owes after a claim that published the address $published",
    async ({ full, batches }) => {
      const signup = await ticketSignup()
      if (full)
        claim.send.mockRejectedValueOnce(new ClaimBatchFullError("no room for the broadcast"))
      claim.send.mockImplementationOnce(batchSend())
      await signup.claim()

      // The burn's funds reach the address, so the account service gives a receipt for its sweep, and
      // the address's scan owes the broadcast again.
      vi.stubGlobal("fetch", async () =>
        Response.json({ validUntil: "2000003600", signature: `0x${"5a".repeat(65)}` }),
      )
      signup.l1.held.add(TUPLE.token)
      await signup.session.sipaDeposits.apply(SIPA, {
        type: "broadcastRepublish",
        sinceBlock: 1,
        at: signup.session.page.now(),
      })
      await ledgerPass()

      expect(job()).toMatchObject({ kind: "registration", state: "sent", tokens: [TUPLE.token] })
      expect(signup.sent).toHaveLength(batches)
    },
  )
})
