/** Each executor sends nothing while its broadcast cannot run yet: it returns when to ask again. */
import { afterEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  fixed,
  loadRecords,
  registrationPendingError,
  type BroadcastJobOf,
  type SipaDepositFields,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { slotExecutor } from "@obsidion/wallet-features/flows/broadcasts/slotExecutor"
import {
  rotationExecutor,
  type ExecutorSession,
} from "@obsidion/wallet-features/flows/broadcasts/rotationBroadcastExecutor"
import {
  registrationExecutor,
  type RegistrationBroadcastStores,
  type RegistrationRebuildFront,
} from "@obsidion/wallet-features/flows/broadcasts/registrationExecutor"
import { feeRowTable } from "../../support/feeRowTable"
import { closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"
import { seedSipaDeposit } from "../../support/sipaDeposits"
import { OWNER, SIPA, TWO_KEY, signedRecord, testRotations } from "../../support/backupAdd"
import { L2_ADDRESS, pendingRecord, seedRegistration } from "../../support/registrationFixtures"

const TUPLE = {
  portal: "0x00000000000000000000000000000000000000a0",
  l2Token: `0x${"01".repeat(32)}`,
  rollupVersion: "1",
} as OxideEnvTuple
const WALLET = { networkId: "0xnet" } as ObsidionWallet
const attempt = { onTxHash: async () => {} }
/** A wallet whose keys are not unlocked. */
const locked = { sessionKeys: async () => undefined }
const FACTORY = "0x00000000000000000000000000000000000000fa"
const OTHER_ACCOUNT = "0x00000000000000000000000000000000000000f2"

/** `base` with `extra` in place, keeping the getters its prototype holds. */
const over = <T extends object>(base: T, extra: object): T =>
  Object.assign(Object.create(Object.getPrototypeOf(base) as object) as T, base, extra)

afterEach(closeTestSession)

describe("a deposit address's broadcast", () => {
  const address = `0x${"e1".repeat(20)}` as Address
  const job = { address, kind: "deposit", source: { type: "slot" } } as BroadcastJobOf<"slot">
  /** The session's SIPA keys, ready, for the account the two-key rotation moves to. */
  const keys = { recipient: AztecAddress.fromStringUnsafe(TWO_KEY), account: {} }

  /** The current session over `values`, owing the broadcast of `address`. */
  async function owing(values: Parameters<typeof openTestSession>[0] = {}) {
    const session = openTestSession({ primed: { tuple: TUPLE }, ...values })
    await seedSipaDeposit({
      sipaAddress: address,
      phase: "sweeping",
      messageSecret: `0x${"5a".repeat(32)}`,
      recipientHash: "0x02",
      recoveryAddress: "",
      l1ChainId: 31337,
      networkId: "0xnet",
      tokenAddress: TUPLE.portal,
      amountAtomic: "5000000000000000000",
      tokenSymbol: "DAI",
      startTime: 1,
    } as SipaDepositFields)
    return session
  }

  it("waits for an unlock while the session's SIPA keys are not ready", async () => {
    const session = await owing()
    expect(await slotExecutor(WALLET, session).send(job, attempt)).toMatchObject({
      deferred: { until: expect.any(Number), wait: "unlock" },
    })
  })

  it("waits while a backup passkey's balance move holds the note it would pay with", async () => {
    const backupRotations = testRotations()
    await backupRotations.put(signedRecord({ phase: "moved" }))
    const session = await owing({ sipaKeys: keys, backupRotations })
    expect(await slotExecutor(WALLET, session).send(job, attempt)).toMatchObject({
      deferred: { until: expect.any(Number), wait: "balanceMove" },
    })
  })

  it("waits for the registration while the rail answers that it is pending", async () => {
    const session = await owing({
      sipaKeys: keys,
      backupRotations: testRotations(),
      contractService: {},
      sponsors: {
        context: async () => {
          throw registrationPendingError({ pending: "message" })
        },
      },
    })
    expect(await slotExecutor(WALLET, session).send(job, attempt)).toMatchObject({
      deferred: { until: expect.any(Number), wait: "registration" },
    })
  })
})

describe("a backup passkey rotation's broadcast", () => {
  it("waits for an unlock while the wallet is locked", async () => {
    const backupRotations = testRotations()
    await backupRotations.put(signedRecord({ phase: "published" }))
    const session = { backupRotations, page: { now: () => 1_000 }, auth: locked }
    const job = {
      address: SIPA.toLowerCase(),
      source: { type: "rotation", owner: OWNER },
    } as unknown as BroadcastJobOf<"rotation">
    expect(
      await rotationExecutor(WALLET, session as unknown as ExecutorSession).send(job, attempt),
    ).toMatchObject({ deferred: { until: 31_000, wait: "unlock" } })
  })
})

describe("a registration's broadcast", () => {
  /** The current session over `values`, owing the broadcast of a pending registration. */
  async function owing(values: Parameters<typeof openTestSession>[0]) {
    const session = openTestSession(values)
    const record = pendingRecord({ broadcast: false })
    await seedRegistration(record)
    await loadRecords(session.registrations.view)
    const job = {
      address: record.sipaAddress.toLowerCase(),
      kind: "registration",
      source: { type: "registration", account: record.account },
    } as BroadcastJobOf<"registration">
    return { session, job }
  }

  it("waits for an unlock while the wallet is locked", async () => {
    const { session, job } = await owing({ auth: locked })
    const executor = registrationExecutor(
      WALLET,
      {} as RegistrationRebuildFront,
      session as unknown as RegistrationBroadcastStores,
      fixed("contractService", {} as never),
    )
    expect(await executor.send(job, attempt)).toMatchObject({
      deferred: { until: expect.any(Number), wait: "unlock" },
    })
  })

  it("waits while its payload's rebuild must wait", async () => {
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const { session, job } = await owing({
      auth: { sessionKeys: async () => ({ secretKey: new Fr(123n), authProvider }) },
      accountRecord: {
        get: async () => ({ signKeyConfig: { webauthnData: { credentialId: "cred" } } }),
      },
    })
    const wallet = {
      networkId: "0xnet",
      createObsidionAccount: async () => ({
        getAddress: () => ({ toString: () => L2_ADDRESS }),
        getAuthProvider: () => authProvider,
      }),
    } as unknown as ObsidionWallet
    const tuple = {
      ...TUPLE,
      token: FACTORY,
      forwardingTable: FACTORY,
      relayExecutor: FACTORY,
    } as OxideEnvTuple
    // The test page reads the env through the resolver record on L1, so the read is replaced.
    const chain = over(session.page.chain, {
      oxideEnv: {
        read: async () => ({
          tuple: { registrationSIPAFactory: FACTORY, forwardingTable: FACTORY },
          env: { factory: FACTORY, feeToken: FACTORY, l1ChainId: 31337 },
          publicClient: {},
        }),
      },
      // The address holds nothing, so the first broadcast asks no sweep and goes on to its payload.
      feeTokenBridgeTuple: { read: async () => tuple },
      sipaDeploymentTable: () => ({ read: async () => feeRowTable(tuple, ["registration"]) }),
      l1Client: () => ({ readContract: async () => 0n }),
    })
    const front = {
      askRules: {},
      detectionDeps: async () => ({
        env: { factory: FACTORY },
        // The unlocked secret predicts another account, so the rebuild waits.
        l1: { predictAccountAddress: async () => OTHER_ACCOUNT },
        registrations: session.registrations,
        deposits: session.sipaDeposits,
        close: async () => {},
        turn: <T>(work: () => Promise<T>) => work(),
      }),
    } as unknown as RegistrationRebuildFront
    const executor = registrationExecutor(
      wallet,
      front,
      over(session, {
        page: over(session.page, { chain }),
      }) as unknown as RegistrationBroadcastStores,
      fixed("contractService", {} as never),
    )
    expect(await executor.send(job, attempt)).toMatchObject({
      deferred: { until: expect.any(Number) },
    })
  })
})
