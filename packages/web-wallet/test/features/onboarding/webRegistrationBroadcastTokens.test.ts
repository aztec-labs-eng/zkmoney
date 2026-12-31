// @vitest-environment node
/**
 * What a registration's broadcast publishes when a ticket claim sends it, which address it refuses,
 * and which tokens of the address it sweeps.
 */
import { afterEach, describe, expect, it } from "vitest"
import { keccak256, type Address, type Hex } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { deploymentOfTuples, type OxideDeploymentTable } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createRegistrationBroadcaster,
  registrationBroadcastCalls,
  registrationSweepsOwed,
  type RegistrationBroadcastPayload,
} from "@obsidion/front-core"
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  RECOVERY_LOG_FIELDS,
  type ClaimFpcGateWitness,
  type ContractService,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { assignReads } from "../../support/fakeReads"
import { feeRowTable } from "../../support/feeRowTable"
import { closeTestSession, defaultConfig, seedDeviceKeys } from "../../support/page"
import {
  relayContracts,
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
const USDT = MAINNET_USDT.toString() as Address
const FACTORY = `0x${"fa".repeat(20)}` as Address
/** A sandbox deployment's fee token, and a token of another row. */
const FEE_TOKEN = `0x${"d4".repeat(20)}` as Address
const OTHER_TOKEN = `0x${"e2".repeat(20)}` as Address
const SIPA = `0x${"c3".repeat(20)}` as Address
const OTHER_SIPA = `0x${"c4".repeat(20)}` as Address
const USER = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
const REGISTRATION_DATA: Hex = "0x1234"
/** 2100-01-01, unix seconds. */
const FAR = 4_102_444_800n

/** The bridge entry of `token`, whose deployment settles its fees in `feeToken`. */
const tupleOf = (token: Address, feeToken: Address) =>
  ({
    version: "v6",
    gitSha: "",
    timestamp: "2026-10-14T00:00:00.000Z",
    deployedAt: "2026-10-14T00:00:00.000Z",
    portal: `0x${token.slice(2, 4).repeat(19)}a0`,
    token,
    feeToken,
    l2Token: `0x${"01".repeat(32)}`,
    enclaveUrl: "https://enclave.example/rpc",
    pcr0: "",
    rollupVersion: "1",
    ensDomain: "zk.money",
    depositSIPAFactory: `0x${"fd".repeat(20)}`,
    registrationSIPAFactory: FACTORY,
    forwardingTable: `0x${"fb".repeat(20)}`,
    relayExecutor: `0x${"e0".repeat(20)}`,
    feeJar: `0x${"f1".repeat(20)}`,
  } as OxideEnvTuple)

/** A table with the fee token's row, which prices a registration, and a row that takes deposits alone. */
function twoRows(): OxideDeploymentTable {
  const deployment = deploymentOfTuples([
    tupleOf(FEE_TOKEN, FEE_TOKEN),
    tupleOf(OTHER_TOKEN, FEE_TOKEN),
  ])
  const terms = { sweepTip: 0n, beneficiaryFee: 1n }
  const [fee, other] = deployment.bridges
  return {
    deployment,
    rows: [
      { bridge: fee!, intents: { deposit: terms, registration: terms }, txAmountCap: 1n },
      { bridge: other!, intents: { deposit: terms }, txAmountCap: 1n },
    ],
  }
}

/** What the session signed for the address: one passkey, one recovery entry, earned terms. */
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
  domainAuth: { nonce: 7n, deadline: FAR, signature: "0x0d" },
  signedTerms: { fee: 5n, minDeposit: 6n, nonce: 8n, deadline: FAR, signature: "0x0f" },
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
  sharedSecretSalt: `0x${"09".repeat(32)}`,
  recovery: [
    {
      tag: new Fr(5n),
      payload: Array.from({ length: RECOVERY_LOG_FIELDS }, (_, i) => new Fr(BigInt(i + 1))),
    },
  ],
}

const GATE: ClaimFpcGateWitness = {
  kind: "nameClaim",
  nameHash: new Uint8Array(32).fill(0x0d),
  account: new Uint8Array(20).fill(0x0c),
  r: new Fr(5n),
  deadline: new Uint8Array(32).fill(1),
  claimSig: new Uint8Array(64).fill(0x0e),
}
/** The registration rail of an account that has yet to subscribe. */
const RAIL = relaySponsor({ railId: 0, subscribe: { gate: GATE } })

/**
 * The account's session on `chainId`, whose registration address holds `held`, with what sends
 * the address's broadcast outside the ledger, as a ticket claim does.
 */
async function signedUp({
  chainId = 1,
  table = feeRowTable(tupleOf(DAI, DAI), ["registration"]),
  held = [],
}: { chainId?: number; table?: OxideDeploymentTable; held?: Address[] } = {}) {
  await seedDeviceKeys({ storageId: "a1" })
  const l1 = relayL1(SIPA)
  for (const token of held) l1.held.add(token)
  const { wallet, sent } = relayWallet()
  const session = openTestSession({
    config: { ...defaultConfig, l1ChainId: chainId },
    sponsors: { context: async () => RAIL },
  })
  const tuple = table.rows[0]!.bridge.tuple
  assignReads(session.page.chain, {
    oxideTuple: () => tuple,
    feeTokenBridgeTuple: () => tuple,
    sipaDeploymentTable: () => table,
    ...l1Reads(l1.client),
  })
  const deps = {
    wallet,
    account: { getAddress: () => USER } as ObsidionAccount,
    contractService: relayContracts as unknown as ContractService,
    handle: "alice",
    session,
  }
  return { l1, session, deps, batches: () => sent.map(sentBatch) }
}

afterEach(closeTestSession)

describe("a registration's broadcast sent outside the ledger", () => {
  it("subscribes with the event and the recovery entries alone, and keeps the claim", async () => {
    const { deps, batches, session } = await signedUp({ held: [DAI] })

    expect(await createRegistrationBroadcaster(deps)(PAYLOAD)).toBe(TX_HASH)

    const [batch] = batches()
    expect(batch).toMatchObject({ entrypoint: "subscribe", user: USER.toString() })
    expect(batch!.calls.map(({ name }) => name)).toEqual(["notify_sipa_recipient", "post"])
    expect(await session.nameClaims.get(USER.toString())).toMatchObject({
      handle: "alice",
      nonce: "7",
      deadline: FAR.toString(),
      signature: "0x0d",
      terms: { fee: "5", minDeposit: "6", nonce: "8", deadline: FAR.toString(), signature: "0x0f" },
    })
  })

  it("refuses an address its factory would not deploy, before anything is sent", async () => {
    const { deps, l1, batches } = await signedUp()
    l1.predicted = OTHER_SIPA

    await expect(createRegistrationBroadcaster(deps)(PAYLOAD)).rejects.toThrow(OTHER_SIPA)
    expect(batches()).toEqual([])
  })

  it("publishes an address that has code without asking its factory", async () => {
    const { deps, l1, batches } = await signedUp()
    l1.deployed = true
    l1.predicted = OTHER_SIPA

    expect(await createRegistrationBroadcaster(deps)(PAYLOAD)).toBe(TX_HASH)
    expect(batches()).toHaveLength(1)
  })
})

describe("the calls a ticket claim carries for a registration", () => {
  it("are the event and the recovery entries, with no sweep of what the address holds", async () => {
    const { deps } = await signedUp({ held: [DAI] })

    const calls = await registrationBroadcastCalls(deps, PAYLOAD)

    const requests = await Promise.all(calls.map((call) => call.request()))
    expect(requests.flatMap((request) => request.calls).map(({ name }) => name)).toEqual([
      "notify_sipa_recipient",
      "post",
    ])
  })

  it("are refused for an address its factory would not deploy", async () => {
    const { deps, l1 } = await signedUp()
    l1.predicted = OTHER_SIPA

    await expect(registrationBroadcastCalls(deps, PAYLOAD)).rejects.toThrow(OTHER_SIPA)
  })
})

describe("the tokens a registration's broadcast sweeps", () => {
  it("are the fee token alone on a chain with no swap, whatever else the address holds", async () => {
    const { session } = await signedUp({
      chainId: 31337,
      table: twoRows(),
      held: [FEE_TOKEN, OTHER_TOKEN],
    })

    expect(await registrationSweepsOwed(session.page, SIPA, undefined)).toEqual([
      { token: FEE_TOKEN, attempt: 0 },
    ])
  })

  it("are each held token the mainnet sweep swaps into the fee token", async () => {
    const { session } = await signedUp({ held: [DAI, USDC, USDT] })

    expect(await registrationSweepsOwed(session.page, SIPA, undefined)).toEqual([
      { token: DAI, attempt: 0 },
      { token: USDC, attempt: 0 },
      { token: USDT, attempt: 0 },
    ])
  })
})
