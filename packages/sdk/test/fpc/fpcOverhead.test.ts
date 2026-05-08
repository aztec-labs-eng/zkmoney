/**
 * FPC Gas Overhead Measurement
 *
 * Measures the gas overhead of `sponsor_call_zk` in the ObsidionFPC,
 * comparing the full sponsor path against the baseline `calibrate` path.
 *
 * The overhead = sponsor_call_zk gas - calibrate gas, which captures the
 * cost of ZK cert chain proof verification, Schnorr signature verification,
 * nullifier push, and fee payer setup.
 *
 * Public and private overheads differ because when the sponsored function
 * enqueues a public call, the tx shifts into public-pricing and the FPC's
 * own private side effects get repriced at AVM rates.
 *
 * Requires a running Aztec sandbox (`aztec start --sandbox`) + Anvil.
 */

import { describe, it, expect, beforeAll } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { GasSettings } from "@aztec/stdlib/gas"
import { FunctionCall } from "@aztec/stdlib/abi"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { DefaultEntrypoint } from "@aztec/entrypoints/default"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { SetPublicAuthwitContractInteraction } from "@aztec/aztec.js/authorization"
import { ObsidionFPCContract } from "@obsidion/contracts"
import { TokenContract as AztecTokenContract } from "@aztec/noir-contracts.js/Token"
import { setupTest, deployTestToken } from "../utils"
import { setupObsidionFPC, type ObsidionFPCFixture } from "../utils/obsidionFpcFixture.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  buildNoirFunctionCall,
  buildExtraHashedArgs,
  calibrateObsidionFPC,
} from "../../src/feePaymentMethod/obsidion-fpc-helpers.js"
import {
  FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PUBLIC,
  FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PUBLIC,
  FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PRIVATE,
  FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PRIVATE,
  FPC_TEARDOWN_L2_GAS,
  FPC_TEARDOWN_DA_GAS,
} from "../../src/feePaymentMethod/fpc-gas-constants.js"

interface GasValues {
  gasLimits: { l2Gas: number; daGas: number }
  teardownGasLimits: { l2Gas: number; daGas: number }
}

function toGas(simResult: any): GasValues {
  return {
    gasLimits: {
      l2Gas: Number(simResult.gasUsed.totalGas.l2Gas),
      daGas: Number(simResult.gasUsed.totalGas.daGas),
    },
    teardownGasLimits: {
      l2Gas: Number(simResult.gasUsed.teardownGas.l2Gas),
      daGas: Number(simResult.gasUsed.teardownGas.daGas),
    },
  }
}

let wallet: ObsidionWalletTest
let deployerAccount: BaseAccount
let userAddress: any
let recipientAddress: any
let fixture: ObsidionFPCFixture
let fpcContract: ObsidionFPCContract
let tokenContract: any
let publicTokenContract: any
let sponsorCallZkSelector: number

let calibratePrivateGas: GasValues
let calibratePublicGas: GasValues
let sponsorPrivateGas: GasValues
let sponsorPublicGas: GasValues

/**
 * Simulate sponsor_call_zk to measure its gas. Builds the full interaction
 * with cert chain proof and Schnorr signature, then simulates via
 * DefaultEntrypoint + pxe.simulateTx (same pattern as calibrate).
 */
async function measureSponsorCallZk(
  sampleCall: FunctionCall,
  date: number,
  txIndex: number,
): Promise<GasValues> {
  const noirCall = await buildNoirFunctionCall(sampleCall)

  const approvalHash = await poseidon2HashWithSeparator(
    [BigInt(date), BigInt(txIndex), fixture.tpkMHash],
    sponsorCallZkSelector,
  )
  const signature = await fixture.schnorrInstance.constructSignature(
    approvalHash.toBuffer(),
    fixture.grumpkinPrivKey,
  )
  const sigBytes = Array.from(signature.toBuffer())

  const authWit = await wallet.createAuthWit(userAddress, {
    caller: fixture.fpcAddress,
    call: sampleCall,
  })

  const interaction = fpcContract.methods
    .sponsor_call_zk(
      noirCall,
      userAddress,
      fixture.certChainVkey,
      fixture.certChainProof,
      fixture.grumpkinPkX,
      fixture.grumpkinPkY,
      fixture.rootCaHash,
      fixture.tpkMHash,
      sigBytes,
      date,
      txIndex,
    )
    .with({
      authWitnesses: [authWit],
      extraHashedArgs: await buildExtraHashedArgs(sampleCall),
    })

  const payload = await interaction.request()
  const payloadWithFeePayer = new ExecutionPayload(
    payload.calls,
    payload.authWitnesses,
    payload.capsules,
    payload.extraHashedArgs,
    fixture.fpcAddress,
  )

  const entrypoint = new DefaultEntrypoint()
  const nodeInfo = await wallet.node.getNodeInfo()
  const chainInfo = {
    chainId: new Fr(nodeInfo.l1ChainId),
    version: new Fr(nodeInfo.rollupVersion),
  }
  const gasSettings = GasSettings.forEstimation({
    maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
  })
  const txRequest = await entrypoint.createTxExecutionRequest(
    payloadWithFeePayer,
    gasSettings,
    chainInfo,
  )

  const simResult = await wallet.pxe.simulateTx(txRequest, {
    simulatePublic: true,
    skipTxValidation: true,
    skipFeeEnforcement: true,
    scopes: [userAddress, fixture.fpcAddress, deployerAccount.getAddress()],
  })

  return toGas(simResult)
}

function getUtcDateInt(): number {
  const now = new Date()
  return now.getUTCFullYear() * 10000 + (now.getUTCMonth() + 1) * 100 + now.getUTCDate()
}

describe("FPC gas overhead", () => {
  beforeAll(async () => {
    const setup = await setupTest(true)
    wallet = setup.wallet
    deployerAccount = setup.accounts[0]
    const userAccount = setup.accounts[1]
    userAddress = userAccount.getAddress()
    recipientAddress = setup.accounts[2].getAddress()

    const sponsoredFeePaymentMethod = setup.sponsoredFeePaymentMethod
    const deployOptions = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    }

    // Deploy ObsidionFPC
    fixture = await setupObsidionFPC(wallet, deployerAccount, sponsoredFeePaymentMethod)
    fpcContract = ObsidionFPCContract.at(fixture.fpcAddress, fixture.fpcArtifact, wallet)
    sponsorCallZkSelector = (await fpcContract.methods.sponsor_call_zk.selector())
      .toField()
      .toNumber()

    // Deploy ObsidionToken for private call tests
    const { contract: token } = await deployTestToken(
      wallet,
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      0n,
      undefined,
      "OverheadToken",
      "OT",
      18n,
      deployOptions,
    )
    tokenContract = token
    await tokenContract.methods.mint_to_private(userAddress, 100000n).send(deployOptions)

    // Deploy standard Aztec Token for public call tests
    const publicDeploy = await AztecTokenContract.deploy(
      wallet,
      deployerAccount.getAddress(),
      "PublicToken",
      "PT",
      18,
    ).send(deployOptions)
    publicTokenContract = publicDeploy.contract
    await publicTokenContract.methods
      .mint_to_public(deployerAccount.getAddress(), 100000n)
      .send(deployOptions)

    await wallet.registerSender(deployerAccount.getAddress())

    const date = getUtcDateInt()
    let txIndexCounter = 0

    // ── Measure calibrate (private) ─────────────────────────────────
    {
      const sampleCall = await tokenContract.methods
        .transfer_private_to_private(userAddress, recipientAddress, 10n, 0)
        .getFunctionCall()

      const calibrateResult = await calibrateObsidionFPC({
        fpcContract,
        wallet,
        sampleCall,
        userAddress,
        operatorAddress: deployerAccount.getAddress(),
        fpcAddress: fixture.fpcAddress,
      })

      // Wrap in GasValues shape for comparison. calibrate has no teardown.
      calibratePrivateGas = {
        gasLimits: { l2Gas: calibrateResult.l2Gas, daGas: calibrateResult.daGas },
        teardownGasLimits: { l2Gas: 0, daGas: 0 },
      }
    }

    // ── Measure calibrate (public) ──────────────────────────────────
    {
      const authwitNonce = Fr.random()
      const action = publicTokenContract.methods.transfer_in_public(
        deployerAccount.getAddress(),
        recipientAddress,
        10n,
        authwitNonce,
      )
      const setAuthwit = await SetPublicAuthwitContractInteraction.create(
        wallet,
        deployerAccount.getAddress(),
        { caller: fixture.fpcAddress, action },
        true,
      )
      await setAuthwit.send(deployOptions)
      const sampleCall = await action.getFunctionCall()

      const calibrateResult = await calibrateObsidionFPC({
        fpcContract,
        wallet,
        sampleCall,
        userAddress: deployerAccount.getAddress(),
        operatorAddress: deployerAccount.getAddress(),
        fpcAddress: fixture.fpcAddress,
      })

      calibratePublicGas = {
        gasLimits: { l2Gas: calibrateResult.l2Gas, daGas: calibrateResult.daGas },
        teardownGasLimits: { l2Gas: 0, daGas: 0 },
      }
    }

    // ── Measure sponsor_call_zk (private) ───────────────────────────
    {
      const sampleCall = await tokenContract.methods
        .transfer_private_to_private(userAddress, recipientAddress, 10n, 0)
        .getFunctionCall()

      sponsorPrivateGas = await measureSponsorCallZk(sampleCall, date, txIndexCounter++)
    }

    // ── Measure sponsor_call_zk (public) ────────────────────────────
    {
      const authwitNonce = Fr.random()
      const action = publicTokenContract.methods.transfer_in_public(
        deployerAccount.getAddress(),
        recipientAddress,
        10n,
        authwitNonce,
      )
      const setAuthwit = await SetPublicAuthwitContractInteraction.create(
        wallet,
        deployerAccount.getAddress(),
        { caller: fixture.fpcAddress, action },
        true,
      )
      await setAuthwit.send(deployOptions)
      const sampleCall = await action.getFunctionCall()

      sponsorPublicGas = await measureSponsorCallZk(sampleCall, date, txIndexCounter++)
    }

    // ── Print all measurements ──────────────────────────────────────
    console.log("=== FPC OVERHEAD MEASUREMENTS ===")
    console.log("Calibrate private:", calibratePrivateGas.gasLimits)
    console.log("Calibrate public: ", calibratePublicGas.gasLimits)
    console.log("Sponsor private:  ", sponsorPrivateGas.gasLimits)
    console.log("Sponsor public:   ", sponsorPublicGas.gasLimits)
    console.log(
      "Private overhead:  L2=",
      sponsorPrivateGas.gasLimits.l2Gas - calibratePrivateGas.gasLimits.l2Gas,
      " DA=",
      sponsorPrivateGas.gasLimits.daGas - calibratePrivateGas.gasLimits.daGas,
    )
    console.log(
      "Public overhead:   L2=",
      sponsorPublicGas.gasLimits.l2Gas - calibratePublicGas.gasLimits.l2Gas,
      " DA=",
      sponsorPublicGas.gasLimits.daGas - calibratePublicGas.gasLimits.daGas,
    )
  })

  it("calibrate + overhead exactly matches sponsor_call_zk gas", () => {
    expect(calibratePublicGas.gasLimits.l2Gas + FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PUBLIC).toBe(
      sponsorPublicGas.gasLimits.l2Gas,
    )

    expect(calibratePublicGas.gasLimits.daGas + FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PUBLIC).toBe(
      sponsorPublicGas.gasLimits.daGas,
    )

    expect(calibratePrivateGas.gasLimits.l2Gas + FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PRIVATE).toBe(
      sponsorPrivateGas.gasLimits.l2Gas,
    )

    expect(calibratePrivateGas.gasLimits.daGas + FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PRIVATE).toBe(
      sponsorPrivateGas.gasLimits.daGas,
    )
  })

  it("captured constants match measured values", () => {
    const measured = {
      publicL2: sponsorPublicGas.gasLimits.l2Gas - calibratePublicGas.gasLimits.l2Gas,
      publicDA: sponsorPublicGas.gasLimits.daGas - calibratePublicGas.gasLimits.daGas,
      privateL2: sponsorPrivateGas.gasLimits.l2Gas - calibratePrivateGas.gasLimits.l2Gas,
      privateDA: sponsorPrivateGas.gasLimits.daGas - calibratePrivateGas.gasLimits.daGas,
      teardownL2: sponsorPublicGas.teardownGasLimits.l2Gas,
      teardownDA: sponsorPublicGas.teardownGasLimits.daGas,
    }

    const mismatches =
      FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PUBLIC !== measured.publicL2 ||
      FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PUBLIC !== measured.publicDA ||
      FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PRIVATE !== measured.privateL2 ||
      FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PRIVATE !== measured.privateDA ||
      FPC_TEARDOWN_L2_GAS !== measured.teardownL2 ||
      FPC_TEARDOWN_DA_GAS !== measured.teardownDA

    if (mismatches) {
      console.log("Update fpc-gas-constants.ts:")
      console.log(`  export const FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PUBLIC = ${measured.publicL2};`)
      console.log(`  export const FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PUBLIC = ${measured.publicDA};`)
      console.log(`  export const FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PRIVATE = ${measured.privateL2};`)
      console.log(`  export const FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PRIVATE = ${measured.privateDA};`)
      console.log(`  export const FPC_TEARDOWN_L2_GAS = ${measured.teardownL2};`)
      console.log(`  export const FPC_TEARDOWN_DA_GAS = ${measured.teardownDA};`)
    }

    expect(FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PUBLIC).toBe(measured.publicL2)
    expect(FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PUBLIC).toBe(measured.publicDA)
    expect(FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PRIVATE).toBe(measured.privateL2)
    expect(FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PRIVATE).toBe(measured.privateDA)
    expect(FPC_TEARDOWN_L2_GAS).toBe(measured.teardownL2)
    expect(FPC_TEARDOWN_DA_GAS).toBe(measured.teardownDA)
  })
})
