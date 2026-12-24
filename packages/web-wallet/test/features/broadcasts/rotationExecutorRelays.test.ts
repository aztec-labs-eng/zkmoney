// @vitest-environment node
/**
 * A backup passkey rotation's broadcasts: the first publishes the address ahead of its funding, and
 * a later one asks a relayer to sweep the tokens the address holds.
 */
import { afterEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  persistedRotation,
  type BackupPublish,
  type BroadcastJobOf,
  type BroadcastRelay,
} from "@obsidion/front-core"
import { MAINNET_DAI, MAINNET_USDC } from "@obsidion/l1-contracts/deposit_tokens.js"
import { encodeDeployAndSweep } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  encodeAddPasskeyIntentData,
  encodeAddPasskeyProofs,
  RECOVERY_LOG_FIELDS,
  recoveryEntryToHex,
} from "@obsidion/sdk"
import {
  rotationExecutor,
  type ExecutorSession,
} from "@obsidion/wallet-features/flows/broadcasts/rotationBroadcastExecutor"
import {
  addr,
  createdRecord,
  OWNER,
  SIPA,
  signedRecord,
  storedRotation,
  testRotations,
  TWO_KEY,
  word,
} from "../../support/backupAdd"
import { assignReads } from "../../support/fakeReads"
import { feeRowTable } from "../../support/feeRowTable"
import { closeTestSession, defaultConfig } from "../../support/page"
import {
  RELAY_DEADLINE,
  relayContracts,
  relayedCall,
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
  rollupVersion: "6",
  depositSIPAFactory: `0x${"fd".repeat(20)}`,
  addPasskeySIPAFactory: FACTORY,
  forwardingTable: `0x${"fb".repeat(20)}`,
  relayExecutor: `0x${"e0".repeat(20)}`,
  feeJar: FEE_JAR,
} as OxideEnvTuple
const USER = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
const COMMITMENT = word(18)
const INTENT_HASH = word(17)

/** The signed change, whose address is a clone of the add-passkey factory. */
const STORED = storedRotation({
  deployArgs: {
    implementation: addr(16),
    intentHash: INTENT_HASH,
    recoveryCommitment: COMMITMENT,
    resweepable: false,
  },
})
const ROTATION = persistedRotation(STORED)
/** The backup's recovery pointer, which the broadcast posts. */
const POINTER = recoveryEntryToHex({
  tag: new Fr(5n),
  payload: Array.from({ length: RECOVERY_LOG_FIELDS }, (_, i) => new Fr(BigInt(i + 1))),
})
/** One publication that landed in block 60. */
const LANDED: BackupPublish = {
  count: 1,
  l2Block: 60,
  lastAt: 1,
  history: [{ l2Block: 60, at: 1 }],
}

/** The rail that pays the owner's broadcasts. */
const RAIL = relaySponsor()

const job = (relays?: BroadcastRelay[]) =>
  ({
    address: SIPA.toLowerCase(),
    kind: "deposit",
    source: { type: "rotation", owner: OWNER },
    ...(relays && { relays }),
  } as BroadcastJobOf<"rotation">)

/** The factory's sweep of `token` from the address, as a relay request on the rail names it. */
const sweepOf = (token: Address) =>
  relayedCall(RAIL, {
    to: FACTORY,
    data: encodeDeployAndSweep({
      recoveryCommitment: COMMITMENT,
      resweepable: false,
      token,
      relayer: FEE_JAR,
      intentData: encodeAddPasskeyIntentData(ROTATION.intent),
      proofs: encodeAddPasskeyProofs(ROTATION.signature),
    }),
  })

/** A request for `token` that a relayer can still run. */
const live = (token: Address, attempt = 0): BroadcastRelay => ({
  token,
  requestId: `0x${"11".repeat(32)}`,
  deadline: RELAY_DEADLINE,
  attempt,
})

const REQUEST_ID = expect.stringMatching(/^0x[0-9a-f]{64}$/)
const WAITS_ON_RELAY = { deferred: { until: expect.any(Number), wait: "relay" } }

/**
 * The session owing the broadcast of the rotation `stored`, whose address holds `held`. `publish`:
 * what its record counts of earlier broadcasts.
 */
async function owing({
  held = [],
  publish,
  stored = STORED,
}: { held?: Address[]; publish?: BackupPublish; stored?: typeof STORED } = {}) {
  const l1 = relayL1(SIPA)
  for (const token of held) l1.held.add(token)
  const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
  const { wallet, sent } = relayWallet({
    createObsidionAccount: async () => ({
      getAddress: () => USER,
      getAuthProvider: () => authProvider,
    }),
  })
  const backupRotations = testRotations()
  await backupRotations.put(
    signedRecord({
      phase: "published",
      rotation: stored,
      backup: { ...createdRecord().backup, pointer: POINTER },
      ...(publish && { publish }),
    }),
  )
  const session = openTestSession({
    config: { ...defaultConfig, l1ChainId: 1 },
    auth: { sessionKeys: async () => ({ secretKey: new Fr(123n), authProvider }) },
    backupRotations,
    contractService: relayContracts,
    sponsors: { context: async () => RAIL },
  })
  assignReads(session.page.chain, {
    feeTokenBridgeTuple: () => TUPLE,
    sipaDeploymentTable: () => feeRowTable(TUPLE, ["add-passkey"]),
    l1Client: () => l1.client,
    oxideEnv: () => ({ env: { factory: addr(13), ensDomain: "zk.money" } }),
  })
  const reported: {
    txHash: string
    tokens: readonly Address[]
    relays: readonly BroadcastRelay[] | undefined
  }[] = []
  const executor = rotationExecutor(wallet, session as unknown as ExecutorSession)
  return {
    l1,
    /** Each batch the wallet took, decoded. */
    batches: () => sent.map(sentBatch),
    reported,
    /** How many broadcasts the rotation's record counts. */
    published: async () => (await backupRotations.get(OWNER))?.publish?.count ?? 0,
    landed: (relays?: BroadcastRelay[], republishSince?: number) =>
      executor.landed({ ...job(relays), ...(republishSince !== undefined && { republishSince }) }),
    send: (relays?: BroadcastRelay[]) =>
      executor.send(job(relays), {
        onTxHash: async (txHash, tokens, sentRelays) => {
          reported.push({ txHash, tokens, relays: sentRelays })
        },
      }),
  }
}

afterEach(closeTestSession)

describe("a rotation's first broadcast", () => {
  it("publishes the address and the recovery pointer ahead of its funding", async () => {
    const { send, batches, reported, published } = await owing()

    expect(await send()).toBe(TX_HASH)

    const [batch] = batches()
    expect(batch).toMatchObject({ entrypoint: "sponsor", user: USER.toString() })
    expect(batch!.calls.map(({ name }) => name)).toEqual(["notify_sipa_recipient", "post"])
    expect(batch!.calls[0]).toMatchObject({
      to: TUPLE.l2Token,
      args: {
        recipient: TWO_KEY,
        shared_secret_salt: BigInt(word(9)),
        resweepable: false,
        intent_hash_hi: BigInt(INTENT_HASH) >> 128n,
        intent_hash_lo: BigInt(INTENT_HASH) & ((1n << 128n) - 1n),
      },
    })
    expect(batch!.calls[1]!.args).toMatchObject({ count: 1n })
    expect(reported).toEqual([{ txHash: TX_HASH, tokens: [], relays: [] }])
    expect(await published()).toBe(1)
  })
})

describe("a rotation's broadcast of a funded address", () => {
  it("carries a relay per held token, reports their requests and counts the send", async () => {
    const { send, batches, reported, published } = await owing({
      held: [DAI, USDC],
      publish: LANDED,
    })

    expect(await send()).toBe(TX_HASH)

    const [batch] = batches()
    expect(batch!.calls.map(({ name }) => name)).toEqual([
      "notify_sipa_recipient",
      "post",
      "relay",
      "relay",
    ])
    expect(batch!.relays).toEqual([
      { ...(await sweepOf(DAI)), gasLimit: 1_155_000n, deadline: RELAY_DEADLINE },
      { ...(await sweepOf(USDC)), gasLimit: 1_275_000n, deadline: RELAY_DEADLINE },
    ])
    expect(reported).toEqual([
      {
        txHash: TX_HASH,
        tokens: [DAI, USDC],
        relays: [
          { token: DAI, requestId: REQUEST_ID, deadline: RELAY_DEADLINE, attempt: 0 },
          { token: USDC, requestId: REQUEST_ID, deadline: RELAY_DEADLINE, attempt: 0 },
        ],
      },
    ])
    expect(await published()).toBe(2)
  })

  it("asks only for the tokens with no request that can still run", async () => {
    const { send, batches, reported } = await owing({ held: [DAI, USDC], publish: LANDED })

    expect(await send([live(DAI)])).toBe(TX_HASH)

    expect(batches()[0]!.relays).toEqual([
      { ...(await sweepOf(USDC)), gasLimit: 1_275_000n, deadline: RELAY_DEADLINE },
    ])
    expect(reported[0]).toMatchObject({ tokens: [USDC], relays: [{ token: USDC, attempt: 0 }] })
  })

  it.each<[string, Address[], BroadcastRelay[]]>([
    ["the published address holds nothing", [], []],
    ["every held token has a request that can still run", [DAI], [live(DAI)]],
  ])("waits, counting no send, while %s", async (_, held, relays) => {
    const { send, batches, published } = await owing({ held, publish: LANDED })

    expect(await send(relays)).toEqual(WAITS_ON_RELAY)
    expect(batches()).toEqual([])
    expect(await published()).toBe(1)
  })

  it("asks an expired request again as the next attempt, with a quarter more gas each", async () => {
    const { send, batches, reported } = await owing({ held: [DAI], publish: LANDED })

    expect(await send([{ ...live(DAI), deadline: 1 }])).toBe(TX_HASH)

    expect(batches()[0]!.relays).toMatchObject([{ gasLimit: 1_443_750n }])
    expect(reported[0]!.relays).toEqual([
      { token: DAI, requestId: REQUEST_ID, deadline: RELAY_DEADLINE, attempt: 1 },
    ])
  })

  it("asks afresh for funds that came after a request ran", async () => {
    const ran = live(DAI, 3)
    const { l1, send, batches, reported } = await owing({ held: [DAI], publish: LANDED })
    l1.ran.add(ran.requestId)

    expect(await send([ran])).toBe(TX_HASH)

    expect(batches()[0]!.relays).toMatchObject([{ gasLimit: 1_155_000n }])
    expect(reported[0]!.relays).toMatchObject([{ token: DAI, attempt: 0 }])
  })

  const intentArgs = { ...STORED.deployArgs, rollupVersion: "6", forwardingTable: addr(78) }
  it.each([
    // The deployment's factory predicts another address for the rotation's args.
    ["another set's factory", STORED, addr(77)],
    ["the intent factory", storedRotation({ deployArgs: intentArgs }), SIPA],
  ])("ends the job of an address %s minted, sending nothing", async (_, stored, predicted) => {
    const { l1, send, batches, published } = await owing({ held: [DAI], publish: LANDED, stored })
    l1.predicted = predicted

    await expect(send()).rejects.toMatchObject({ code: "deposit.addressRetired" })
    expect(batches()).toEqual([])
    expect(await published()).toBe(1)
  })
})

describe("a republished rotation's landing before its broadcast mines", () => {
  it.each<[string, Address[], BroadcastRelay[] | undefined, boolean]>([
    ["holds while every held token has a request that can still run", [DAI], [live(DAI)], true],
    ["is owed again while a held token has no request", [DAI, USDC], [live(DAI)], false],
    ["never holds for a job that keeps no requests", [], undefined, false],
  ])("%s", async (_, held, relays, covered) => {
    const { landed } = await owing({ held, publish: LANDED })

    // The republish is judged from block 61 on, past the publication in block 60.
    expect(await landed(relays, 61)).toBe(covered)
  })
})
