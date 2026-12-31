// @vitest-environment node
/**
 * A registration's broadcasts: the first posts the recovery entries, and each asks a relayer for one
 * sweep that registers the name.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { keccak256, type Address, type Hex, type PublicClient } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  fixed,
  loadRecords,
  type BroadcastJobOf,
  type BroadcastRelay,
  type PendingRegistrationRecord,
  type RegistrationBroadcastPayload,
} from "@obsidion/front-core"
import { MAINNET_DAI, MAINNET_USDC } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  DEPLOY_AND_SWEEP_SELECTOR,
  encodeDeployAndSweep,
} from "@obsidion/l1-contracts/sipa_factory.js"
import {
  BATCH_FEE_ROOM,
  encodeRegistrationProofs,
  RECOVERY_LOG_FIELDS,
  type ClaimFpcGateWitness,
} from "@obsidion/sdk"
import {
  registrationExecutor,
  type RegistrationBroadcastStores,
  type RegistrationRebuildFront,
} from "@obsidion/wallet-features/flows/broadcasts/registrationExecutor"
import { assignReads } from "../../support/fakeReads"
import { feeRowTable } from "../../support/feeRowTable"
import { closeTestSession, defaultConfig, seedDeviceKeys } from "../../support/page"
import {
  pendingRecord,
  seedRegistration,
  seedRegistrationRail,
  storedRegistration,
} from "../../support/registrationFixtures"
import {
  allowanceReads,
  RELAY_DEADLINE,
  relayContracts,
  relayedCall,
  l1Reads,
  relayL1,
  relaySponsor,
  relayWallet,
  sentBatch,
  TX_HASH,
} from "../../support/relayBatches"
import { openTestSession } from "../../support/session"

const DAI = MAINNET_DAI.toString() as Address
const USDC = MAINNET_USDC.toString() as Address
const FACTORY = `0x${"fa".repeat(20)}` as Address
const FEE_JAR = `0x${"f1".repeat(20)}` as Address
const TUPLE = {
  version: "v6",
  gitSha: "",
  timestamp: "2026-10-14T00:00:00.000Z",
  deployedAt: "2026-10-14T00:00:00.000Z",
  portal: `0x${"a0".repeat(20)}`,
  token: DAI,
  feeToken: DAI,
  l2Token: `0x${"01".repeat(32)}`,
  enclaveUrl: "https://enclave.example/rpc",
  pcr0: "",
  rollupVersion: "1",
  ensDomain: "zk.money",
  depositSIPAFactory: `0x${"fd".repeat(20)}`,
  registrationSIPAFactory: FACTORY,
  forwardingTable: `0x${"fb".repeat(20)}`,
  relayExecutor: `0x${"e0".repeat(20)}`,
  feeJar: FEE_JAR,
} as OxideEnvTuple
const SIPA = `0x${"c3".repeat(20)}` as Address
const COMMITMENT = `0x${"03".repeat(32)}` as const
const SALT = `0x${"09".repeat(32)}` as const
const USER = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
const REGISTRATION_DATA: Hex = "0x1234"
/** A deadline past every request's: 2100-01-01. */
const FAR = 4_102_444_800n

/** What the session signed for the address: one passkey, one recovery entry. */
const PAYLOAD: RegistrationBroadcastPayload = {
  sipaAddress: SIPA,
  sipaArgs: {
    implementation: `0x${"1c".repeat(20)}`,
    intentHash: keccak256(REGISTRATION_DATA),
    recoveryCommitment: COMMITMENT,
    resweepable: false,
  },
  registrationData: REGISTRATION_DATA,
  consentSig: "0x0c",
  bootstrap: `0x${"44".repeat(20)}`,
  domainAuth: { nonce: 7n, deadline: FAR, signature: "0x0d" },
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
  recipient: USER.toString(),
  sharedSecretSalt: SALT,
  recovery: [
    {
      tag: new Fr(5n),
      payload: Array.from({ length: RECOVERY_LOG_FIELDS }, (_, i) => new Fr(BigInt(i + 1))),
    },
  ],
}

/** The NameClaim a first batch subscribes against. */
const GATE: ClaimFpcGateWitness = {
  kind: "nameClaim",
  nameHash: new Uint8Array(32).fill(0x0d),
  account: new Uint8Array(20).fill(0x0c),
  r: new Fr(5n),
  deadline: new Uint8Array(32).fill(1),
  claimSig: new Uint8Array(64).fill(0x0e),
}
/** The registration rail, which relays the factory's `deployAndSweep` and no other call. */
const RAIL = { railId: 0, relay: { target: FACTORY, selector: DEPLOY_AND_SWEEP_SELECTOR } }
/** The rail before the account subscribed, and after. */
const UNSUBSCRIBED = relaySponsor({ ...RAIL, subscribe: { gate: GATE } })
const SUBSCRIBED = relaySponsor(RAIL)

/** A front whose rebuild fails the case: these broadcasts send the payload the session signed. */
const NO_REBUILD = {
  askRules: {},
  detectionDeps: async () => {
    throw new Error("rebuilt the payload")
  },
} as unknown as RegistrationRebuildFront

/** The address the deployment's factory predicts for the registration. */
const RENEWED = `0x${"d7".repeat(20)}` as Address
const CONTRACT = `0x${"c0".repeat(20)}` as Address
/** L1 as the deployment answers it: its controller sweeps from its factory, which mints `RENEWED`. */
const DEPLOYMENT = {
  tuple: { ...TUPLE, registry: CONTRACT },
  env: {
    registry: CONTRACT,
    factory: CONTRACT,
    ensDomain: TUPLE.ensDomain,
    resolverOperator: CONTRACT,
    rollupVersion: 1n,
    l1ChainId: 1,
    feeToken: DAI,
    namePortalRecipient: `0x${"00".repeat(32)}`,
  },
  publicClient: {
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "predictSIPA"
        ? RENEWED
        : functionName === "isRegistrationFactory"
        ? true
        : CONTRACT,
  } as unknown as PublicClient,
}

/** A front whose rebuild finds the keys' own account, and nothing at the address. */
const rebuilding = ({ registrations }: Pick<RegistrationBroadcastStores, "registrations">) =>
  ({
    askRules: {},
    detectionDeps: async () => ({
      env: DEPLOYMENT.env,
      l1: { predictAccountAddress: async () => pendingRecord().account },
      registrations,
      deposits: { readSweeps: async () => [], readBalance: async () => 0n },
      close: async () => {},
      turn: <T>(work: () => Promise<T>) => work(),
    }),
  } as unknown as RegistrationRebuildFront)

/** The L2 block of the address's earlier broadcast, and the one a republish looks for its own from. */
const POSTED_AT = 3
const REPUBLISHED_FROM = 10
const job = (relays?: BroadcastRelay[]) =>
  ({
    address: SIPA,
    kind: "registration",
    source: { type: "registration", account: pendingRecord().account },
    republishSince: REPUBLISHED_FROM,
    ...(relays && { relays }),
  } as BroadcastJobOf<"registration">)

/** The address's `SIPA` event, as the PXE stores its fields. */
const SIPA_EVENT = {
  event: {
    shared_secret_salt: BigInt(SALT),
    resweepable: false,
    intent_hash_hi: BigInt(PAYLOAD.sipaArgs.intentHash) >> 128n,
    intent_hash_lo: BigInt(PAYLOAD.sipaArgs.intentHash) & ((1n << 128n) - 1n),
  },
}

/** The factory's sweep of `token` from the address, as a relay request on the rail names it. */
const sweepOf = (token: Address) =>
  relayedCall(SUBSCRIBED, {
    to: FACTORY,
    data: encodeDeployAndSweep({
      recoveryCommitment: COMMITMENT,
      resweepable: false,
      token,
      relayer: FEE_JAR,
      intentData: REGISTRATION_DATA,
      proofs: encodeRegistrationProofs(PAYLOAD),
    }),
  })

/** A request for `token` made just now. */
const live = (token: Address): BroadcastRelay => ({
  token,
  requestId: `0x${"11".repeat(32)}`,
  deadline: RELAY_DEADLINE,
  attempt: 0,
})
/** A first request for `token` that no relayer ran before its deadline. */
const expired = (token: Address): BroadcastRelay => ({ ...live(token), deadline: 1 })

/** The first request a broadcast reports for `token`. */
const asked = (token: Address) => ({
  token,
  requestId: expect.stringMatching(/^0x[0-9a-f]{64}$/),
  deadline: RELAY_DEADLINE,
  attempt: 0,
})
const WAITS_ON_RELAY = { deferred: { until: expect.any(Number), wait: "relay" } }

/**
 * The account's session owing the broadcast of a registration whose address holds `held`, too little
 * of the tokens in `short` to register. `posted`: an earlier broadcast posted the recovery entries.
 * `onChain`: the chain still holds that broadcast. `payload`: what the session signed, if it still
 * holds it. `locked`: the wallet's keys are not unlocked. `over`: the record's other fields.
 * `front`: what a rebuild reads.
 */
async function owing({
  held = [],
  short = [],
  posted = false,
  onChain = posted,
  payload = PAYLOAD,
  locked = false,
  over = {},
  front = () => NO_REBUILD,
}: {
  held?: Address[]
  short?: Address[]
  posted?: boolean
  onChain?: boolean
  payload?: RegistrationBroadcastPayload | null
  locked?: boolean
  over?: Partial<PendingRegistrationRecord>
  front?: (session: RegistrationBroadcastStores) => RegistrationRebuildFront
} = {}) {
  await seedDeviceKeys({ storageId: "a1" })
  const l1 = relayL1(SIPA)
  for (const token of held) l1.held.add(token)
  for (const token of short) l1.short.add(token)
  const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
  let spendable = SUBSCRIBED.allowance
  const { wallet, sent } = relayWallet({
    ...allowanceReads(() => spendable),
    createObsidionAccount: async () => ({
      getAddress: () => USER,
      getAuthProvider: () => authProvider,
    }),
    getPrivateEvents: async (_event: unknown, { fromBlock = 0 }: { fromBlock?: number }) =>
      onChain && fromBlock <= POSTED_AT ? [SIPA_EVENT] : [],
  })
  const session = openTestSession({
    config: { ...defaultConfig, l1ChainId: 1 },
    auth: {
      sessionKeys: async () => (locked ? undefined : { secretKey: new Fr(123n), authProvider }),
    },
    sponsors: { context: async () => (onChain ? SUBSCRIBED : UNSUBSCRIBED) },
    // The passkey a rebuild signs for.
    accountRecord: {
      get: async () => ({ signKeyConfig: { webauthnData: { credentialId: "cred" } } }),
    },
  }) as unknown as ReturnType<typeof openTestSession> & RegistrationBroadcastStores
  assignReads(session.page.chain, {
    oxideTuple: () => TUPLE,
    feeTokenBridgeTuple: () => TUPLE,
    sipaDeploymentTable: () => feeRowTable(TUPLE, ["registration"]),
    ...l1Reads(l1.client),
  })
  const record = pendingRecord({
    sipaAddress: SIPA,
    l2Address: USER.toString(),
    l1ChainId: 1,
    broadcast: posted,
    ...over,
  })
  await seedRegistration(record)
  await loadRecords(session.registrations.view)
  await seedRegistrationRail(record, {
    phase: "resolved",
    messageSecret: SALT,
    origin: {
      protocol: "factory",
      sipaFactory: FACTORY,
      implementation: PAYLOAD.sipaArgs.implementation,
      intentHash: PAYLOAD.sipaArgs.intentHash,
      resweepable: false,
      recoveryAccount: `0x${"4e".repeat(20)}`,
      recoveryCommitment: COMMITMENT,
      accountFactory: `0x${"af".repeat(20)}`,
      forwardingTable: TUPLE.forwardingTable as Address,
    },
  })
  if (payload) session.registrationPayloads.set(SIPA, payload)
  const reported: {
    txHash: string
    tokens: readonly Address[]
    relays: readonly BroadcastRelay[] | undefined
  }[] = []
  const executor = registrationExecutor(
    wallet,
    front(session),
    session,
    fixed("contractService", relayContracts as never),
  )
  return {
    session,
    record,
    /** Leaves `left` of the account's allowance, in AZTEC base units. */
    leaveAllowance: (left: bigint) => {
      spendable = left
    },
    /** Each batch the wallet took, decoded. */
    batches: () => sent.map(sentBatch),
    reported,
    landed: (relays?: BroadcastRelay[]) => executor.landed(job(relays)),
    send: (relays?: BroadcastRelay[]) =>
      executor.send(job(relays), {
        onTxHash: async (txHash, tokens, sentRelays) => {
          reported.push({ txHash, tokens, relays: sentRelays })
        },
      }),
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestSession()
})

describe("a registration's first broadcast", () => {
  it("subscribes with the event, the recovery entries and the sweep of one held token", async () => {
    const { send, batches, reported, session } = await owing({ held: [DAI, USDC] })

    expect(await send()).toBe(TX_HASH)

    const [batch] = batches()
    expect(batch).toMatchObject({ entrypoint: "subscribe", user: USER.toString() })
    expect(batch!.calls.map(({ name }) => name)).toEqual(["notify_sipa_recipient", "post", "relay"])
    expect(batch!.calls[0]).toMatchObject({
      to: TUPLE.l2Token,
      args: {
        recipient: USER.toString(),
        shared_secret_salt: BigInt(SALT),
        resweepable: false,
        intent_hash_hi: BigInt(PAYLOAD.sipaArgs.intentHash) >> 128n,
        intent_hash_lo: BigInt(PAYLOAD.sipaArgs.intentHash) & ((1n << 128n) - 1n),
      },
    })
    expect(batch!.calls[1]!.args).toMatchObject({ count: 1n })
    expect(batch!.relays).toEqual([
      { ...(await sweepOf(DAI)), gasLimit: 1_050_000n, deadline: RELAY_DEADLINE },
    ])
    expect(reported).toEqual([{ txHash: TX_HASH, tokens: [DAI], relays: [asked(DAI)] }])
    expect((await storedRegistration(SIPA))?.broadcast).toBe(true)
    // The claim the batch subscribed against stays for the next one.
    expect(await session.nameClaims.get(USER.toString())).toMatchObject({
      handle: "taga",
      nonce: "7",
      deadline: FAR.toString(),
      signature: "0x0d",
    })
  })

  it.each<[string, Address[]]>([
    ["nothing yet", []],
    ["too little to register", [DAI]],
  ])("posts the recovery entries alone of an address that holds %s", async (_, held) => {
    const { send, batches, reported } = await owing({ held, short: held })

    expect(await send()).toBe(TX_HASH)

    expect(batches()[0]!.calls.map(({ name }) => name)).toEqual(["notify_sipa_recipient", "post"])
    expect(reported).toEqual([{ txHash: TX_HASH, tokens: [], relays: [] }])
    expect((await storedRegistration(SIPA))?.broadcast).toBe(true)
  })
})

describe("a registration's later broadcast", () => {
  it("spends the allowance on the event and the relays, with no recovery entry", async () => {
    const { send, batches, reported } = await owing({ posted: true, held: [DAI] })

    expect(await send()).toBe(TX_HASH)

    const [batch] = batches()
    expect(batch).toMatchObject({ entrypoint: "sponsor", user: USER.toString() })
    expect(batch!.calls.map(({ name }) => name)).toEqual(["notify_sipa_recipient", "relay"])
    expect(batch!.relays).toEqual([
      { ...(await sweepOf(DAI)), gasLimit: 1_050_000n, deadline: RELAY_DEADLINE },
    ])
    expect(reported[0]).toMatchObject({ tokens: [DAI], relays: [{ token: DAI, attempt: 0 }] })
  })

  it.each<[string, Address[], string[]]>([
    ["with the sweep of what it holds", [DAI], ["notify_sipa_recipient", "post", "relay"]],
    ["though it holds nothing", [], ["notify_sipa_recipient", "post"]],
  ])("posts the recovery entries again once the chain dropped them, %s", async (_, held, calls) => {
    const { send, batches } = await owing({ posted: true, onChain: false, held })

    expect(await send()).toBe(TX_HASH)

    const [batch] = batches()
    expect(batch!.entrypoint).toBe("subscribe")
    expect(batch!.calls.map(({ name }) => name)).toEqual(calls)
  })

  it("sweeps the held token that pays for the registration", async () => {
    const { send, batches, reported } = await owing({
      posted: true,
      held: [DAI, USDC],
      short: [DAI],
    })

    expect(await send()).toBe(TX_HASH)

    expect(batches()[0]!.relays).toEqual([
      { ...(await sweepOf(USDC)), gasLimit: 1_165_000n, deadline: RELAY_DEADLINE },
    ])
    expect(reported[0]).toMatchObject({ tokens: [USDC], relays: [{ token: USDC, attempt: 0 }] })
  })

  it("asks again, with more gas, for a sweep whose request expired", async () => {
    const { send, batches, reported } = await owing({ posted: true, held: [DAI] })

    expect(await send([expired(DAI)])).toBe(TX_HASH)

    expect(batches()[0]!.relays).toMatchObject([{ ...(await sweepOf(DAI)), gasLimit: 1_312_500n }])
    expect(reported[0]!.relays).toMatchObject([{ token: DAI, attempt: 1 }])
  })

  it("lowers its price to fit what is left of an allowance that takes a month to refill", async () => {
    const { leaveAllowance, send, batches } = await owing({ posted: true, held: [DAI] })
    await send()
    const left = batches()[0]!.charge - 1n
    leaveAllowance(BATCH_FEE_ROOM + left)

    expect(await send()).toBe(TX_HASH)
    expect(batches()[1]!.charge).toBeLessThanOrEqual(left)
  })

  it("waits while the address holds too little to register", async () => {
    const { send, batches } = await owing({ posted: true, held: [DAI], short: [DAI] })

    expect(await send()).toEqual(WAITS_ON_RELAY)
    expect(batches()).toEqual([])
  })

  it.each<[string, Address[], BroadcastRelay[]]>([
    ["the address holds nothing", [], []],
    ["its request can still run", [DAI], [live(DAI)]],
    ["a request for another held token can run", [DAI, USDC], [live(DAI)]],
  ])("waits, before it rebuilds a payload, while %s", async (_, held, relays) => {
    const { send, batches } = await owing({ posted: true, held, payload: null })

    expect(await send(relays)).toEqual(WAITS_ON_RELAY)
    expect(batches()).toEqual([])
  })

  it("waits for a request L1 can still run, on a device whose clock is hours ahead", async () => {
    const { landed, send, batches } = await owing({ posted: true, held: [DAI] })
    vi.spyOn(Date, "now").mockReturnValue((RELAY_DEADLINE + 10_800) * 1000)

    expect(await landed([live(DAI)])).toBe(true)
    expect(await send([live(DAI)])).toEqual(WAITS_ON_RELAY)
    expect(batches()).toEqual([])
  })

  it("keeps a request only until the claim it rides lapses", async () => {
    const lapsing = { ...PAYLOAD, domainAuth: { ...PAYLOAD.domainAuth, deadline: 1_900_000_000n } }
    const { send, batches, reported } = await owing({ posted: true, held: [DAI], payload: lapsing })

    expect(await send()).toBe(TX_HASH)

    // The ledger holds the request for its full term; the sweep it runs would revert past the claim.
    expect(batches()[0]!.relays).toMatchObject([{ deadline: RELAY_DEADLINE }])
    expect(reported[0]!.relays).toMatchObject([{ token: DAI, deadline: 1_900_000_000 }])
  })
})

describe("a registration's landing without its event", () => {
  it.each<[string, boolean, Address[], BroadcastRelay[] | undefined, boolean, number?]>([
    ["holds while a request can run, whatever it sweeps", true, [DAI, USDC], [live(DAI)], true],
    ["is owed again once no request can run", true, [DAI], [expired(DAI)], false],
    ["never holds for a job that keeps no requests", true, [], undefined, false],
    ["never holds before the recovery entries are posted", false, [], [], false],
    [
      "never holds for a retired address, whatever was requested",
      true,
      [DAI],
      [live(DAI)],
      false,
      5,
    ],
  ])("%s", async (_, posted, held, relays, covered, retiredAt) => {
    const { landed } = await owing({ posted, held, over: { retiredAt } })

    expect(await landed(relays)).toBe(covered)
  })

  it("never holds once the chain dropped the recovery entries, whatever was requested", async () => {
    const { landed } = await owing({ posted: true, onChain: false, held: [DAI] })

    expect(await landed([live(DAI)])).toBe(false)
  })
})

describe("a retired registration address", () => {
  it("ends its job once funds reached it, with the wallet locked and nothing rebuilt", async () => {
    const { send, batches } = await owing({
      held: [DAI],
      posted: true,
      locked: true,
      over: { retiredAt: 5, fundedAt: 4 },
    })

    await expect(send()).rejects.toMatchObject({ code: "deposit.addressRetired" })
    expect(batches()).toEqual([])
    expect(await storedRegistration(SIPA)).toMatchObject({
      phase: "awaiting_deposit",
      retiredAt: 5,
      retries: 0,
    })
  })

  it("moves to the address the deployment derives while it holds nothing, and ends its job", async () => {
    // The session still holds a payload it signed for the retired address, with a live claim.
    const { send, batches, session } = await owing({
      posted: true,
      over: { retiredAt: 5 },
      front: rebuilding,
    })
    assignReads(session.page.chain, { oxideEnv: () => DEPLOYMENT })

    await expect(send()).rejects.toMatchObject({ code: "deposit.addressRetired" })

    expect(batches()).toEqual([])
    expect(await storedRegistration(SIPA)).toMatchObject({ phase: "replaced" })
    expect(await storedRegistration(RENEWED)).toMatchObject({
      phase: "awaiting_deposit",
      broadcast: false,
      tag: pendingRecord().tag,
      fee: pendingRecord().fee,
    })
    expect((await session.sipaDeposits.get(RENEWED))?.broadcast).toMatchObject({
      kind: "registration",
      state: "queued",
    })
  })

  /** A record whose predecessor spent the account's broadcast rail. */
  const SPENT = { replaced: { sipaAddress: RENEWED, refunded: false, broadcastSpent: true } }

  it.each<[string, Partial<PendingRegistrationRecord>, boolean]>([
    ["ends the job of an address whose rail was spent", SPENT, true],
    [
      "keeps it for a retired one, whose renewal rides another rail",
      { ...SPENT, retiredAt: 5 },
      false,
    ],
  ])("%s", async (_, over, ended) => {
    const { send } = await owing({ locked: true, over })

    const sent = send()
    if (ended) await expect(sent).rejects.toMatchObject({ code: "deposit.addressRetired" })
    else expect(await sent).toMatchObject({ deferred: { wait: "unlock" } })
  })
})
