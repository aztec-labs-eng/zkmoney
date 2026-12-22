import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { sepolia } from "viem/chains"
import {
  benchmarkRegistry,
  type ContractService,
  DEFAULT_CONTRACTS,
  nextOperationId,
  PaylinkService,
  TokenService,
} from "@obsidion/sdk"
import type { BenchmarkSample } from "@obsidion/core/types"
import {
  buildColdClaimReport,
  PhaseTimer,
  type PhaseSample,
} from "../../../../sdk/test/testnet/paylink/coldClaimTimers.js"
import {
  setupTestnet,
  skipUnlessTestnet,
  type TestnetSetupResult,
} from "../../../../sdk/test/testnet/setupTestnet.js"
import { getChainTimestamp, waitForPaylinkDepositMined } from "../../../../sdk/test/utils/index.js"
import { createOxideTeeSignerSource } from "../../../src/tee/teeSignerSource.js"

const TEN_MINUTES = 10 * 60_000

const CREATOR_SK = process.env.PAYLINK_TEST_CREATOR_SK
console.log("CREATOR_SK", CREATOR_SK)
const AMOUNT = 100n
process.env.OBSIDION_TX_TIMING_BENCH = "true"
const BRIDGE_RELAYER_URL =
  process.env.TESTNET_BRIDGE_RELAYER_URL ?? "https://relayer.staging.zk.money"
const RELAYER_CLIENT_SECRET =
  process.env.TESTNET_RELAYER_CLIENT_SECRET ?? process.env.RELAYER_CLIENT_SECRET
console.log("RELAYER_CLIENT_SECRET", RELAYER_CLIENT_SECRET)
const RELAYER_HEADERS: Record<string, string> | undefined = RELAYER_CLIENT_SECRET
  ? { "X-Obsidion-Client": RELAYER_CLIENT_SECRET }
  : undefined

const skip = skipUnlessTestnet() || process.env.RUN_PAYLINK_TEE_SMOKE !== "1" || !CREATOR_SK

const loadTeeSigner = (l1RpcUrl: string, contractService: ContractService) =>
  createOxideTeeSignerSource({
    l1RpcUrl,
    l1Chain: sepolia,
    tuple: {
      read: async () => {
        const tuple = await contractService.oxideTuple()
        if (!tuple) throw new Error("No oxide tuple for this network")
        return tuple
      },
    },
    outOfDate: { get: () => ({ status: "pending" }), refresh: () => {} },
  }).load(new AbortController().signal)

describe.skipIf(skip)("direct paylink TEE smoke — testnet de-risk gate", () => {
  let creator: TestnetSetupResult
  let claimer: TestnetSetupResult
  let creatorToken: TokenService
  let creatorPaylink: PaylinkService
  let claimerPaylink: PaylinkService
  let claimerToken: TokenService
  let token: AztecAddress
  const benchmarkSamples: BenchmarkSample[] = []

  beforeAll(async () => {
    benchmarkRegistry.setSampleSink((sample) => benchmarkSamples.push(sample))

    creator = await setupTestnet({
      accountType: "schnorr",
      secretKey: Fr.fromString(CREATOR_SK!),
      dataDirectory: `pxe-paylink-smoke-creator`,
      attachTeeSigner: true,
      loadTeeSigner,
      deployAccount: true,
    })

    claimer = await setupTestnet({
      dataDirectory: `pxe-paylink-smoke-claimer-cold`,
      attachTeeSigner: true,
      loadTeeSigner,
    })

    const contractService = claimer.wallet.contractService
    const resolved = await contractService.getContractAddress(DEFAULT_CONTRACTS.oxideToken)
    if (!resolved)
      throw new Error("[tee-smoke] oxideToken not resolvable through the oxide overlay")
    token = resolved

    creatorToken = await TokenService.create(
      creator.wallet,
      creator.account,
      token,
      creator.teeSigner,
      BRIDGE_RELAYER_URL,
      RELAYER_HEADERS,
    )
    claimerToken = await TokenService.create(
      claimer.wallet,
      claimer.account,
      token,
      claimer.teeSigner,
      BRIDGE_RELAYER_URL,
      RELAYER_HEADERS,
    )

    creatorPaylink = new PaylinkService(
      creator.wallet,
      creator.account,
      creatorToken,
      contractService,
      creator.teeSigner,
    )
    claimerPaylink = new PaylinkService(
      claimer.wallet,
      claimer.account,
      claimerToken,
      contractService,
      claimer.teeSigner,
    )
  }, TEN_MINUTES)

  afterAll(async () => {
    benchmarkRegistry.setSampleSink(undefined)
    await claimer?.teardown()
    await creator?.teardown()
  })

  it(
    "creator funds a direct paylink and a cold claimer claims it",
    async () => {
      await creatorToken.ensureRelayerSenderRegistered()
      await claimerToken.ensureRelayerSenderRegistered()
      await creator.wallet.registerSender(
        AztecAddress.fromStringUnsafe(
          "0x210320c80e7df58fc7564e37012e4bc296ec24122f8cfabe78da98cb21324261",
        ),
      )
      await claimer.wallet.registerSender(
        AztecAddress.fromStringUnsafe(
          "0x210320c80e7df58fc7564e37012e4bc296ec24122f8cfabe78da98cb21324261",
        ),
      )

      console.log("creator", creator.account.getAddress().toString())
      const creatorBalance = await creatorToken.getBalance(creator.account)
      console.log("creatorBalance", creatorBalance)
      if (creatorBalance < AMOUNT) {
        console.warn(
          `[tee-smoke] creator ${creator.fromAddress.toString()} balance ${creatorBalance} < ${AMOUNT}; ` +
            `fund it with testnet oxideToken and re-run. Skipping.`,
        )
        return
      }

      const node = creator.wallet.node
      const params = await creatorPaylink.createPaylinkContract(
        {
          amount: AMOUNT,
          hash: 0n,
          token,
          window: {
            fromClaimable: 0n,
            untilClaimable: BigInt((await getChainTimestamp(node)) + 86_400),
            refundableUntil: 0n,
          },
          masterSecret: Fr.random(),
        },
        DEFAULT_CONTRACTS.paylinkDirect,
        {
          profile: false,
          operationId: nextOperationId("paylink-create"),
          resolveSpendMetadata: creator.resolveSpendMetadata,
          sendOptions: {
            from: creator.account.getAddress(),
            fee: { paymentMethod: creator.passwordFeePaymentMethod },
          },
        },
      )
      console.log("sent paylink contract")
      await waitForPaylinkDepositMined(node, params)

      const claimedBefore = await claimerPaylink.isPaylinkClaimed(params)
      console.log("claimedBefore", claimedBefore)
      expect(claimedBefore).toBe(false)

      const balanceBefore = await claimerToken.getBalance(claimer.account)
      console.log("balanceBefore", balanceBefore)

      const syncTimer = new PhaseTimer()
      const syncedNote = await syncTimer.time("sync_notes", () =>
        claimerPaylink.sync_note(params, claimer.account),
      )
      const syncNotesPhases = syncTimer.result()
      console.log("[tee-smoke] sync_notes phases (ms):", JSON.stringify(syncNotesPhases))
      console.log(
        "[tee-smoke] synced note:",
        JSON.stringify({
          amount: syncedNote.amount.toString(),
          claimableFrom: syncedNote.claimableFrom,
          claimableUntil: syncedNote.claimableUntil,
          validUntil: syncedNote.validUntil,
          expiresAt: syncedNote.expiresAt,
          status: syncedNote.status,
          isClaimable: syncedNote.isClaimable,
          isInGracePeriod: syncedNote.isInGracePeriod,
          isExpired: syncedNote.isExpired,
        }),
      )
      expect(syncedNote.amount).toBe(AMOUNT)
      expect(syncedNote.isClaimable).toBe(true)
      expect(syncedNote.tokenAddress.equals(token)).toBe(true)

      const claim = await claimerPaylink.claimPaylink(
        DEFAULT_CONTRACTS.paylinkDirect,
        params,
        {} as any,
        {
          profile: false,
          operationId: nextOperationId("paylink-claim"),
          kind: "paylink-claim",
          sendOptions: {
            from: claimer.account.getAddress(),
            fee: { paymentMethod: claimer.passwordFeePaymentMethod },
          },
        },
      )
      await claim.txHash
      await claim.txPromise

      const createSample = benchmarkSamples.find((s) => s.flow === "paylink-create")
      const claimSample = benchmarkSamples.find((s) => s.flow === "paylink-claim")
      console.log("[tee-smoke] create phases:", JSON.stringify(createSample?.phases))
      console.log("[tee-smoke] cold-claim phases:", JSON.stringify(claimSample?.phases))

      if (claimSample) {
        const { proving, ...restPhases } = claimSample.phases
        const coldRep: PhaseSample = { ...syncNotesPhases, ...restPhases, prove: proving }
        const report = buildColdClaimReport({
          coldReps: [coldRep],
          warmReps: [],
          coldDiagnostics: [{}],
          warmDiagnostics: [],
        })
        console.log("[tee-smoke] ColdClaimReport:", JSON.stringify(report, null, 2))
      }

      const balanceAfter = await claimerToken.getBalance(claimer.account)
      expect(balanceAfter).toBeGreaterThan(balanceBefore)

      const claimedAfter = await claimerPaylink.isPaylinkClaimed(params)
      expect(claimedAfter).toBe(true)
    },
    TEN_MINUTES,
  )
})
