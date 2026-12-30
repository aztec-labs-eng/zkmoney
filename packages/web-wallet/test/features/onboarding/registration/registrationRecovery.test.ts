import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { assignReads } from "../../../support/fakeReads"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Address, Hex } from "viem"
import {
  hideOwnAccount,
  type PendingRegistrationRecord,
  type SipaDeposit,
  type SipaRecoveryDeps,
} from "@obsidion/front-core"
import { closeTestSession } from "../../../support/page"

const h = vi.hoisted(() => ({
  derive: vi.fn(),
  makeDeriver: vi.fn(),
  run: vi.fn<(deps: SipaRecoveryDeps) => Promise<Hex>>(),
  readDeployed: vi.fn(async () => true),
  readContract: vi.fn(async () => 10n),
  tuple: { token: `0x${"11".repeat(20)}`, registrationSIPAFactory: `0x${"22".repeat(20)}` },
}))
const secret = new Fr(123n)
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  detectHistoricDeployments: async () => ({ historic: [] }),
}))
const fakeAuth = () => ({
  getSecretKey: async () => secret,
  sessionKeys: async () => ({ secretKey: secret, authProvider: {} }),
})
vi.mock("../../../../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => true }))
vi.mock("../../../../src/session/l1Wallet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/session/l1Wallet")>()),
}))
vi.mock("../../../../../front-core/src/engine/deposits/sipaSweep", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSipaDeployed: h.readDeployed,
}))
vi.mock("../../../../../front-core/src/engine/deposits/depositTokens", async (importOriginal) => {
  const { mockLoadDepositFacts, singleToken } = await import("../../../support/depositTokens")
  return mockLoadDepositFacts(importOriginal, () => singleToken(h.tuple.token as Address))
})

const { recoverDeposit } = await import("@obsidion/wallet-features/flows/deposit/sipaRecovery")
const { openTestSession } = await import("../../../support/session")
const { seedRegistration } = await import("../../../support/registrationFixtures")
let session: ReturnType<typeof openTestSession>
const env = { tuple: h.tuple, env: {}, publicClient: { readContract: h.readContract } }
beforeEach(() => {
  session = openTestSession({ auth: fakeAuth() })
  assignReads(session.page.chain, {
    oxideTuple: async () => h.tuple,
    oxideEnv: async () => env,
  })
  vi.spyOn(session.page.chain, "l1Client").mockReturnValue({
    readContract: h.readContract,
  } as never)
})
/** front-core's recovery run and registration deriver, as fakes. */
const steps = { run: h.run, registrationDeriver: h.makeDeriver }
afterEach(closeTestSession)
const sipa = `0x${"33".repeat(20)}` as Address
const owner = `0x${"44".repeat(20)}` as Address
const nameHash = `0x${"66".repeat(32)}` as Hex
const l2Address = `0x${"77".repeat(32)}` as Hex
const sipaArgs = {
  implementation: `0x${"88".repeat(20)}` as Address,
  intentHash: nameHash,
  recoveryCommitment: `0x${"99".repeat(31)}` as Hex,
  resweepable: false,
}
const deposit: SipaDeposit = {
  sipaAddress: sipa,
  recipientL2Address: l2Address,
  messageSecret: nameHash,
  recipientHash: nameHash,
  recoveryAddress: owner,
  l1ChainId: 31337,
  amountAtomic: "1000000000000000000",
  tokenSymbol: "DAI",
  phase: "recoverable",
  startTime: 1,
}

let pending: PendingRegistrationRecord
beforeEach(() => {
  vi.clearAllMocks()
  pending = {
    account: owner,
    tag: "demo",
    nameHash,
    l2Address,
    r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
    credentialId: "Y3JlZC1pZC0wMDE",
    l1ChainId: 31337,
    sipaAddress: sipa,
    fee: "12345678901234567890",
    depositToken: h.tuple.token as Address,
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: 1,
  }
  h.makeDeriver.mockReturnValue(h.derive)
  h.derive.mockResolvedValue({ sipaArgs })
  h.run.mockResolvedValue(nameHash)
})

describe("registration recovery derivation", () => {
  it.each(["12345678901234567890", "0"])(
    "uses the stored fee %s for the original address",
    async (fee) => {
      h.readDeployed.mockResolvedValueOnce(false)
      pending.fee = fee
      await seedRegistration(pending)
      await expect(recoverDeposit(deposit, { session, destination: owner }, steps)).resolves.toBe(
        nameHash,
      )
      expect(h.derive).toHaveBeenCalledTimes(1)
      expect(h.derive).toHaveBeenCalledWith({
        owner,
        nameHash,
        l2Address,
        fee: BigInt(fee),
        masterSecret: secret,
      })
      expect(h.run.mock.calls[0][0].deployment.candidates).toEqual([
        { protocol: "account", sipaFactory: h.tuple.registrationSIPAFactory, args: sipaArgs },
      ])
    },
  )

  it("does not invent a registration candidate when the stored fee is absent", async () => {
    Reflect.deleteProperty(pending, "fee")
    await seedRegistration(pending)
    await recoverDeposit(deposit, { session, destination: owner }, steps)
    expect(h.makeDeriver).not.toHaveBeenCalled()
    expect(h.run.mock.calls[0][0].deployment.candidates).toEqual([])
    // A deployed legacy address can still use the existing direct-recovery path.
    await expect(h.run.mock.calls[0][0].deployment.readDeployed(sipa)).resolves.toBe(true)
  })

  it("sends a recovery that names the account its deposit address commits to", async () => {
    vi.spyOn(session.page.chain, "l1Client").mockReturnValue({
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "balanceOf" ? 10n : owner,
      getCode: async () => "0x01",
      getBalance: async () => 0n,
    } as never)
    const { l1 } = session.page.platform
    const channel = { sendTransaction: async () => nameHash, waitForReceipt: async () => true }
    const exits = hideOwnAccount(
      { ...l1, helperPageChannel: ({ destination }) => ({ ...channel, target: destination }) },
      async () => owner,
    )
    vi.spyOn(l1, "helperPageChannel").mockImplementation(exits.helperPageChannel)
    h.run.mockImplementation((deps) => deps.sendTransaction(sipa, owner))
    const origin = {
      ...sipaArgs,
      protocol: "factory",
      sipaFactory: sipa,
      recoveryAccount: owner,
      accountFactory: sipa,
      forwardingTable: sipa,
    } as const
    await expect(
      recoverDeposit({ ...deposit, origin }, { session, destination: sipa }, steps),
    ).resolves.toBe(nameHash)
  })
})
