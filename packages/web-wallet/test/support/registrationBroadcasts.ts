/**
 * A registration's executor on the ledger: a session owing the broadcast of its address, the L1 and
 * the account service the broadcast asks, and what the wallet took.
 */
import { expect, vi } from "vitest"
import { keccak256, toHex, type Address, type Hex } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  deriveNameClaimR,
  fixed,
  loadRecords,
  SWEEP_OVERDUE_MS,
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
  encodeRegistrationProofs,
  nameClaimNonce,
  RECOVERY_LOG_FIELDS,
  type ClaimFpcGateWitness,
} from "@obsidion/sdk"
import {
  registrationExecutor,
  type RegistrationBroadcastStores,
  type RegistrationRebuildFront,
} from "@obsidion/wallet-features/flows/broadcasts/registrationExecutor"
import { assignReads } from "./fakeReads"
import { feeRowTable } from "./feeRowTable"
import { defaultConfig, seedDeviceKeys } from "./page"
import { nameClaim, pendingRecord, seedRegistration } from "./registrationFixtures"
import {
  relayContracts,
  relayedCall,
  relayL1,
  relaySponsor,
  relayWallet,
  sentBatch,
  SIGN_UP_RELAY_DEADLINE,
} from "./relayBatches"
import { openTestSession } from "./session"

export const DAI = MAINNET_DAI.toString() as Address
export const USDC = MAINNET_USDC.toString() as Address
export const FACTORY = `0x${"fa".repeat(20)}` as Address
const FEE_JAR = `0x${"f1".repeat(20)}` as Address
export const TUPLE = {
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
export const SIPA = `0x${"c3".repeat(20)}` as Address
export const COMMITMENT = `0x${"03".repeat(32)}` as const
export const SALT = `0x${"09".repeat(32)}` as const
export const USER = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
const REGISTRATION_DATA: Hex = "0x1234"
/** A deadline past every request's: 2100-01-01. */
export const FAR = 4_102_444_800n
/** The account's master secret, and the `r` that names it in the nonce of its claim. */
export const SECRET = new Fr(123n)
export const R = deriveNameClaimR(SECRET, pendingRecord().nameHash as Hex, 0)
export const CLAIM_NONCE = BigInt(toHex(await nameClaimNonce(USER, R)))

/** What the session signed for the address: one passkey, one recovery entry. */
export const PAYLOAD: RegistrationBroadcastPayload = {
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
  domainAuth: { nonce: CLAIM_NONCE, deadline: FAR, signature: "0x0d" },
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
/** The registration rail before the account subscribed. */
const UNSUBSCRIBED = relaySponsor({ railId: 0, subscribe: { gate: GATE } })
/** The rail a deposit receipt opens, which relays the factory's `deployAndSweep` for an hour. */
const SWEEP_RAIL = relaySponsor({
  railId: 4,
  relay: { target: FACTORY, selector: DEPLOY_AND_SWEEP_SELECTOR },
  maxRelayLifetime: 3_600n,
})
/** The account service's receipt for the deposit. */
export const RECEIPT = { validUntil: "2000003600", signature: `0x${"5a".repeat(64)}1b` }

/** A front whose rebuild fails the case: these broadcasts send the payload the session signed. */
const NO_REBUILD = {
  askRules: {},
  detectionDeps: async () => {
    throw new Error("rebuilt the payload")
  },
} as unknown as RegistrationRebuildFront

/** The address's job, whose landed broadcasts asked for `relays`. */
const job = (relays?: BroadcastRelay[], republishSince?: number) =>
  ({
    address: SIPA,
    kind: "registration",
    source: { type: "registration", account: pendingRecord().account },
    ...(relays && { relays }),
    ...(republishSince !== undefined && { republishSince }),
  } as BroadcastJobOf<"registration">)

/** The calldata of the factory's sweep of `token` from the address. */
export const sweepData = (token: Address) =>
  encodeDeployAndSweep({
    recoveryCommitment: COMMITMENT,
    resweepable: false,
    token,
    relayer: FEE_JAR,
    intentData: REGISTRATION_DATA,
    proofs: encodeRegistrationProofs(PAYLOAD),
  })
/** The sweep of `token`, as a relay request on the rail names it. */
export const sweepOf = (token: Address) =>
  relayedCall(SWEEP_RAIL, { to: FACTORY, data: sweepData(token) })

/** A request for `token`, made `age` ms ago. */
const request = (token: Address, age: number): BroadcastRelay => ({
  token,
  requestId: `0x${"11".repeat(32)}`,
  requestedAt: Date.now() - age,
  deadline: SIGN_UP_RELAY_DEADLINE,
  attempt: 0,
})
export const live = (token: Address) => request(token, 0)
export const late = (token: Address) => request(token, SWEEP_OVERDUE_MS)
export const WAITS_ON_RELAY = { deferred: { until: expect.any(Number), wait: "relay" } }

/**
 * An account service that signs every claim and gives each sweep `reply`: the nonces it signed over,
 * and the sweeps it was asked a receipt for.
 */
function accountService(reply: () => Response) {
  const signed: string[] = []
  const asked: Hex[] = []
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (url === `${defaultConfig.accountServiceUrl}/domain/sign`) {
      signed.push(body.nonce)
      return Response.json(nameClaim({ nonce: String(BigInt(body.nonce)) }))
    }
    expect(url).toBe(`${defaultConfig.accountServiceUrl}/domain/deposit-receipt`)
    asked.push(body.sweep)
    return reply()
  })
  return { signed, asked }
}

/**
 * The account's session owing the broadcast of a registration whose address holds `held`, too little
 * of the tokens in `short` to register. `receipt`: how the account service answers. `posted`: an
 * earlier broadcast posted the recovery entries. `payload`: what the session signed, if it still
 * holds it. `locked`: the wallet's keys are not unlocked. `over`: the record's other fields.
 * `front`: what a rebuild reads.
 */
export async function owing({
  held = [],
  short = [],
  receipt = () => Response.json(RECEIPT),
  posted = false,
  payload = PAYLOAD,
  locked = false,
  over = {},
  front = () => NO_REBUILD,
}: {
  held?: Address[]
  short?: Address[]
  receipt?: () => Response
  posted?: boolean
  payload?: RegistrationBroadcastPayload | null
  locked?: boolean
  over?: Partial<PendingRegistrationRecord>
  front?: (session: RegistrationBroadcastStores) => RegistrationRebuildFront
} = {}) {
  await seedDeviceKeys({ storageId: "a1" })
  const l1 = relayL1(SIPA)
  for (const token of held) l1.held.add(token)
  for (const token of short) l1.short.add(token)
  const { signed, asked } = accountService(receipt)
  const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
  const { wallet, sent } = relayWallet({
    createObsidionAccount: async () => ({
      getAddress: () => USER,
      getAuthProvider: () => authProvider,
    }),
  })
  const session = openTestSession({
    config: { ...defaultConfig, l1ChainId: 1 },
    auth: {
      sessionKeys: async () => (locked ? undefined : { secretKey: SECRET, authProvider }),
    },
    sponsors: {
      context: async () => UNSUBSCRIBED,
      rail: async () => ({ sponsor: SWEEP_RAIL, rail: SWEEP_RAIL }),
    },
    // The passkey a rebuild signs for.
    accountRecord: {
      get: async () => ({ signKeyConfig: { webauthnData: { credentialId: "cred" } } }),
    },
  }) as unknown as ReturnType<typeof openTestSession> & RegistrationBroadcastStores
  assignReads(session.page.chain, {
    oxideTuple: () => TUPLE,
    feeTokenBridgeTuple: () => TUPLE,
    sipaDeploymentTable: () => feeRowTable(TUPLE, ["registration"]),
    l1Client: () => l1.client,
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
    /** Each batch the wallet took, decoded. */
    batches: () => sent.map(sentBatch),
    /** The nonces the account service signed a claim over. */
    signed,
    /** The sweeps the account service was asked a receipt for. */
    asked,
    reported,
    landed: (relays?: BroadcastRelay[]) => executor.landed(job(relays)),
    send: (relays?: BroadcastRelay[], republishSince?: number) =>
      executor.send(job(relays, republishSince), {
        onTxHash: async (txHash, tokens, sentRelays) => {
          reported.push({ txHash, tokens, relays: sentRelays })
        },
      }),
  }
}
