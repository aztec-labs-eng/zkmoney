/**
 * ClaimFPC Merkle-policy benchmark (live sandbox): per-circuit gate counts (profileTx), metered
 * DA/L2 gas, and the mined transactionFee for the same canonical shapes as the pre-Merkle baseline.
 * `noop` emits no side effects, so the 1/2/4-call spread shows fixed-width ClaimFPC policy cost
 * alongside the kernel overhead added by each dispatched call.
 *
 * Results: benchmark/claim-fpc-merkle/{claim-fpc-merkle.json,claim-fpc-merkle.md,run-meta.json}
 * (named to dodge the `*benchmark*.json` gitignore so results are committable).
 */
import { execSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Gas } from "@aztec-labs/stdlib/gas"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import type { ExecutionPayload, TxHash } from "@aztec-labs/stdlib/tx"
import { keccak256, toBytes, type Hex } from "viem"
import { type TestTokenContract, claimFpcOverheadGas } from "@obsidion/contracts"
import {
  type ClaimFpcMeasuredTx,
  type ClaimFpcRailPolicy,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, deployTestToken } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import {
  type ClaimFPCFixture,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  fixtureRail,
  nameClaimGate,
  openRailSpec,
  TEST_RAIL_REGISTERED,
  setupClaimFPC,
} from "../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasCapture } from "../utils/claimFpc/claimFpcGasRecorder.js"
import { inspectTransaction } from "../utils/bench/txInspector.js"
import { type BenchmarkEntry, writeBenchmarkReport } from "../utils/bench/benchmarkReporter.js"

const REPORT_NAME = "claim-fpc-merkle"
const NAME_HASH = toBytes(keccak256(toBytes("bench")))

describe("ClaimFPC: Merkle-policy benchmark", () => {
  const entries: BenchmarkEntry[] = []
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let user: ObsidionAccount
  let token: TestTokenContract
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy
  let noopCall: FunctionCall

  beforeAll(async () => {
    const setup = await setupTest()
    wallet = setup.wallet
    admin = setup.accounts[0]!
    sponsoredFeePaymentMethod = setup.sponsoredFeePaymentMethod

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    user = await wallet.createObsidionAccount(
      Fr.random(),
      new EcdsaK256AlphaAuthProvider(signingKey),
    )

    const deployed = await deployTestToken(
      wallet,
      admin.getAddress(),
      admin.getAddress(),
      user.getAddress(),
      1n,
    )
    token = deployed.contract as TestTokenContract
    noopCall = (await token.methods.noop().request()).calls[0]!

    fpc = await setupClaimFPC(
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      // Production-shaped open rail: the noop batches all dispatch through its one entry.
      await makeTestClaimFpcConfig([openRailSpec()]),
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
  }, TIMEOUT)

  afterAll(async () => {
    if (entries.length === 0) return
    writeBenchmarkReport(entries, REPORT_NAME)
    const [nodeInfo, minFees] = await Promise.all([
      wallet.node.getNodeInfo(),
      wallet.node.getCurrentMinFees(),
    ])
    const meta = {
      generatedAt: new Date().toISOString(),
      commit: execSync("git rev-parse HEAD").toString().trim(),
      nodeVersion: nodeInfo.nodeVersion,
      rollupVersion: nodeInfo.rollupVersion,
      minFeePerDaGas: String(minFees.feePerDaGas),
      minFeePerL2Gas: String(minFees.feePerL2Gas),
      pinnedOverheadGas: claimFpcOverheadGas(),
    }
    const metaPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../benchmark",
      REPORT_NAME,
      "run-meta.json",
    )
    writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n")
    console.log(`Run metadata written to: ${metaPath}`)
  })

  const sendOptsBase = () => ({
    from: NO_FROM,
    sendMessagesAs: user.getAddress(),
    additionalScopes: [user.getAddress()],
  })

  // Padded limits: capture reports actual simulated gas, so headroom never distorts the
  // measurement, and the `ByAny` entry's per-batch budget dwarfs the declared fee.
  const paddedFee = () => {
    const overhead = claimFpcOverheadGas()
    return {
      gasSettings: {
        gasLimits: new Gas(overhead.daGas * 4, overhead.l2Gas * 2),
        teardownGasLimits: Gas.empty(),
      },
    }
  }

  async function benchCase(functionName: string, payload: ExecutionPayload) {
    const profile = await wallet.profileTx(payload, {
      ...sendOptsBase(),
      profileMode: "gates",
      skipProofGeneration: true,
    })
    const profileSteps = profile.executionSteps.map((step) => ({
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    }))
    expect(profileSteps.length).toBeGreaterThan(0)

    let measured: ClaimFpcMeasuredTx | undefined
    const sent = await wallet.sendTx(
      payload,
      withClaimFpcGasCapture(
        payload,
        { ...sendOptsBase(), fee: paddedFee() },
        (gas) => (measured = gas),
      ),
    )
    expect(measured).toBeDefined()

    const txHash = (sent as { receipt: { txHash: TxHash } }).receipt.txHash
    entries.push({
      flowName: "claim-fpc",
      functionName,
      profileSteps,
      totalGates: profileSteps.reduce((sum, step) => sum + step.gateCount, 0),
      txInspection: await inspectTransaction(txHash, wallet.node, measured),
    })
  }

  it(
    "subscribe[noop]",
    async () => {
      const bootstrapPk = ("0x" + Fr.random().toBuffer().toString("hex")) as Hex
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, bootstrapPk)
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        policy: rail.policy,
        user: user.getAddress(),
        innerCalls: [noopCall],
        gate: nameClaimGate(witness),
      })
      await benchCase("subscribe[noop]", payload)
    },
    TIMEOUT,
  )

  for (const callCount of [1, 2, 4]) {
    it(
      `sponsor[${Array(callCount).fill("noop").join(",")}]`,
      async () => {
        const payload = await buildClaimSponsorPayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: rail.railId,
          policy: rail.policy,
          user: user.getAddress(),
          innerCalls: Array(callCount).fill(noopCall),
        })
        await benchCase(`sponsor[${Array(callCount).fill("noop").join(",")}]`, payload)
      },
      TIMEOUT,
    )
  }
})
