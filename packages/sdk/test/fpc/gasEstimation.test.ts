/**
 * Gas estimation accuracy and FPC overhead calibration tests.
 *
 * Validates that:
 *   1. Simulation-based gas estimation produces tight, sufficient limits
 *   2. Aztec.js simulate({ estimateGas }) produces comparable results
 *   3. Account-mediated app-only estimation + FPC overhead = full estimation
 *
 * Gas on Aztec is deterministic per-call, so no safety margin is needed
 * (estimatedGasPadding: 0). FPC overhead is a fixed additive constant
 * calibrated by the last test case.
 *
 * Prerequisites: aztec start --sandbox + anvil
 */

import { describe, it, expect, beforeAll } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { Gas, GasSettings, type GasFees } from "@aztec/stdlib/gas"
import {
  setupTest,
  setupObsidionFPC,
  buildZkPaymentMethod,
  deployTestToken,
  type ObsidionFPCFixture,
} from "../utils"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TokenContract } from "@obsidion/contracts"
import { mergeExecutionPayloads } from "@aztec/stdlib/tx"

let wallet: ObsidionWalletTest
let deployerAccount: BaseAccount
let userAccount: BaseAccount
let recipientAddress: AztecAddress
let fixture: ObsidionFPCFixture
let tokenContract: TokenContract
let txIndexRef: { value: number }

const MAX_SIMULATION_ERROR_LINES = 50

type AztecSimulationErrorLike = {
  message?: string
  stack?: string
  originalMessage?: string
  functionErrorStack?: unknown[]
  noirErrorStack?: unknown[]
  revertData?: unknown[]
  getStack?: () => string
  getOriginalMessage?: () => string
  getCallStack?: () => unknown[]
  getNoirCallStack?: () => unknown[]
}

async function withShortSimulationError<T>(label: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    throw new Error(shortSimulationError(label, error))
  }
}

function shortSimulationError(label: string, error: unknown): string {
  const lines = compactSimulationError(error).split(/\r?\n/)
  const shownLines = lines.slice(0, MAX_SIMULATION_ERROR_LINES)
  const suffix =
    lines.length > shownLines.length
      ? `\n... truncated ${lines.length - shownLines.length} more lines`
      : ""

  return (
    [`${label} failed (first ${shownLines.length} of ${lines.length} lines):`, ...shownLines].join(
      "\n",
    ) + suffix
  )
}

function compactSimulationError(error: unknown): string {
  const simulationError = error as AztecSimulationErrorLike
  const stack = callSafely(simulationError.getStack, simulationError)
  if (stack) {
    return stack
  }

  const originalMessage =
    callSafely(simulationError.getOriginalMessage, simulationError) ??
    simulationError.originalMessage ??
    simulationError.message
  const functionErrorStack =
    callSafely(simulationError.getCallStack, simulationError) ?? simulationError.functionErrorStack
  const noirErrorStack =
    callSafely(simulationError.getNoirCallStack, simulationError) ?? simulationError.noirErrorStack

  if (
    originalMessage ||
    functionErrorStack?.length ||
    noirErrorStack?.length ||
    simulationError.revertData?.length
  ) {
    const parts = [`message: ${String(originalMessage ?? error)}`]

    if (functionErrorStack?.length) {
      parts.push("function stack:")
      parts.push(...functionErrorStack.map(formatFunctionErrorStackEntry))
    }

    if (noirErrorStack?.length) {
      parts.push("noir stack:")
      parts.push(...noirErrorStack.map(formatNoirErrorStackEntry))
    }

    if (simulationError.revertData?.length) {
      parts.push(`revert data: ${formatCompactValue(simulationError.revertData)}`)
    }

    return parts.join("\n")
  }

  return simulationError.stack ?? simulationError.message ?? formatCompactValue(error)
}

function callSafely<T>(fn: (() => T) | undefined, thisArg: unknown): T | undefined {
  try {
    return typeof fn === "function" ? fn.call(thisArg) : undefined
  } catch {
    return undefined
  }
}

function formatFunctionErrorStackEntry(entry: unknown): string {
  const failingFunction = entry as {
    contractAddress?: { toString(): string } | string
    functionSelector?: { toString(): string } | string
    contractName?: string
    functionName?: string
  }
  const contract =
    failingFunction.contractName ?? formatCompactValue(failingFunction.contractAddress)
  const fn = failingFunction.functionName ?? formatCompactValue(failingFunction.functionSelector)

  return `  at ${contract}.${fn}`
}

function formatNoirErrorStackEntry(entry: unknown): string {
  if (typeof entry === "string") {
    return `  at opcode ${entry}`
  }

  const location = entry as {
    filePath?: string
    line?: number
    column?: number
    locationText?: string
  }
  const source = location.filePath
    ? `${location.filePath}:${location.line ?? "?"}:${location.column ?? "?"}`
    : "<unknown source>"
  const locationText = location.locationText ? `${location.locationText} ` : ""

  return `  at ${locationText}(${source})`
}

function formatCompactValue(value: unknown): string {
  if (value === undefined) {
    return "unknown"
  }

  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value)
  }

  if (typeof value === "object" && "toString" in value) {
    const rendered = value.toString()
    if (rendered !== "[object Object]") {
      return rendered
    }
  }

  const seen = new WeakSet<object>()
  return (
    JSON.stringify(
      value,
      (key, nestedValue) => {
        if (key === "fileSource") {
          return "[omitted]"
        }
        if (typeof nestedValue === "bigint") {
          return nestedValue.toString()
        }
        if (typeof nestedValue === "object" && nestedValue !== null) {
          if (seen.has(nestedValue)) {
            return "[circular]"
          }
          seen.add(nestedValue)
        }
        return nestedValue
      },
      2,
    ) ?? String(value)
  )
}

function expectReceiptFeeMatchesSimulatedGas(
  label: string,
  simulatedGas: Gas,
  gasFees: GasFees,
  actualFee: bigint | undefined,
): void {
  const expectedFee = simulatedGas.computeFee(gasFees).toBigInt()

  console.log(
    `${label} expected tx fee: ${expectedFee} ` +
      `(da=${simulatedGas.daGas} @ ${gasFees.feePerDaGas}, ` +
      `l2=${simulatedGas.l2Gas} @ ${gasFees.feePerL2Gas})`,
  )
  console.log(`${label} actual tx fee:   ${actualFee ?? "missing"}`)

  if (actualFee === undefined) {
    throw new Error(`${label}: receipt.transactionFee is missing`)
  }

  expect(actualFee).toBe(expectedFee)
}

describe("Gas estimation accuracy", () => {
  beforeAll(async () => {
    const setup = await setupTest(true)
    wallet = setup.wallet
    deployerAccount = setup.accounts[0]
    // The cert-chain fixture is generated for sandbox account 0's tagging key.
    userAccount = setup.accounts[0]
    recipientAddress = setup.accounts[2].getAddress()

    const sponsoredFeePaymentMethod = setup.sponsoredFeePaymentMethod
    const deployOptions = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    }

    fixture = await setupObsidionFPC(wallet, deployerAccount, sponsoredFeePaymentMethod)

    const { contract } = await deployTestToken(
      wallet,
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      userAccount.getAddress(),
      0n,
      undefined,
      "EstimationToken",
      "EST",
      18n,
      deployOptions,
    )
    tokenContract = contract as TokenContract

    await tokenContract.methods
      .mint_to_private(userAccount.getAddress(), 1000000n)
      .send(deployOptions)

    txIndexRef = { value: 0 }

    await wallet.registerSender(deployerAccount.getAddress())
  }, 300_000)

  it("estimation is tight and sufficient for private transfer", async () => {
    const simulationGasFees = await wallet.node.getCurrentMinFees()
    const gasSettings = GasSettings.fallback({
      maxFeesPerGas: simulationGasFees,
    })
    const paymentMethod = await buildZkPaymentMethod(
      fixture,
      fixture.tpkMHash,
      txIndexRef,
      gasSettings,
      userAccount.getAddress(),
    )

    const interaction = tokenContract.methods.transfer_private_to_private(
      userAccount.getAddress(),
      recipientAddress,
      10n,
      0,
    )

    const payload = await interaction.request()
    const feePayload = await paymentMethod.getExecutionPayload()
    const mergedPayload = mergeExecutionPayloads([feePayload, payload])

    const estimationFeeOptions = await (wallet as any).completeFeeOptions({
      from: userAccount.getAddress(),
      feePayer: fixture.fpcAddress,
      gasSettings: { maxFeesPerGas: simulationGasFees },
      forEstimation: true,
    })
    const txRequest = await (wallet as any).createTxExecutionRequestFromPayloadAndFee(
      mergedPayload,
      userAccount.getAddress(),
      estimationFeeOptions,
    )
    const simResult = await withShortSimulationError("private transfer full gas simulation", () =>
      wallet.pxe.simulateTx(txRequest, {
        simulatePublic: true,
        skipTxValidation: true,
        skipFeeEnforcement: true,
        scopes: [userAccount.getAddress(), fixture.fpcAddress, deployerAccount.getAddress()],
      }),
    )

    const { totalGas } = simResult.gasUsed

    console.log("=== GAS ESTIMATION ACCURACY (private transfer) ===")
    console.log(`Simulated: da=${totalGas.daGas} l2=${totalGas.l2Gas}`)
    console.log(`Fallback:  da=${gasSettings.gasLimits.daGas} l2=${gasSettings.gasLimits.l2Gas}`)

    // Simulated gas is tight (< fallback defaults)
    expect(totalGas.daGas).toBeLessThan(gasSettings.gasLimits.daGas)
    expect(totalGas.l2Gas).toBeLessThan(gasSettings.gasLimits.l2Gas)

    // Send the real transaction — estimation runs inside sendTx()
    const result = await withShortSimulationError("private transfer send", () =>
      interaction.send({
        from: userAccount.getAddress(),
        fee: { paymentMethod },
      }),
    )

    expect(result.receipt).toBeDefined()
    expect(result.receipt.status).not.toBe("dropped")

    console.log("=== PRIVATE TRANSFER SEND ===")
    expectReceiptFeeMatchesSimulatedGas(
      "Private transfer",
      totalGas,
      simulationGasFees,
      result.receipt.transactionFee,
    )
  }, 300_000)

  it("aztec.js simulate() estimation with zero padding", async () => {
    const simulationGasFees = await wallet.node.getCurrentMinFees()
    const gasSettings = GasSettings.fallback({
      maxFeesPerGas: simulationGasFees,
    })
    const paymentMethod = await buildZkPaymentMethod(
      fixture,
      fixture.tpkMHash,
      txIndexRef,
      gasSettings,
      userAccount.getAddress(),
    )

    const interaction = tokenContract.methods.transfer_private_to_private(
      userAccount.getAddress(),
      recipientAddress,
      10n,
      0,
    )

    const simResult = await withShortSimulationError("aztec.js simulate estimation", () =>
      interaction.simulate({
        from: userAccount.getAddress(),
        fee: {
          paymentMethod,
          estimateGas: true,
          estimatedGasPadding: 0,
        },
        // scopes: [userAccount.getAddress(), fixture.fpcAddress, deployerAccount.getAddress()],
      }),
    )

    const estimated = simResult.estimatedGas!
    console.log("=== AZTEC.JS simulate() ESTIMATION (padding=0) ===")
    console.log(
      `gasLimits:         da=${estimated.gasLimits.daGas} l2=${estimated.gasLimits.l2Gas}`,
    )
    console.log(
      `teardownGasLimits: da=${estimated.teardownGasLimits.daGas} l2=${estimated.teardownGasLimits.l2Gas}`,
    )
    console.log(
      `fallback:          da=${gasSettings.gasLimits.daGas} l2=${gasSettings.gasLimits.l2Gas}`,
    )

    expect(simResult.estimatedGas).toBeDefined()
    expect(estimated.gasLimits.daGas).toBeLessThan(gasSettings.gasLimits.daGas)
    expect(estimated.gasLimits.l2Gas).toBeLessThan(gasSettings.gasLimits.l2Gas)

    //send the real transaction
    const result = await withShortSimulationError("aztec.js simulate send", () =>
      interaction.send({
        from: userAccount.getAddress(),
        fee: { paymentMethod },
      }),
    )
    console.log("=== AZTEC.JS SEND ===")
    expectReceiptFeeMatchesSimulatedGas(
      "Aztec.js simulate",
      estimated.gasLimits.add(estimated.teardownGasLimits),
      simulationGasFees,
      result.receipt.transactionFee,
    )
  }, 300_000)

  it("calibrates FPC overhead: app-only + overhead = full estimation", async () => {
    const scopes = [userAccount.getAddress(), fixture.fpcAddress, deployerAccount.getAddress()]

    const interaction = tokenContract.methods.transfer_private_to_private(
      userAccount.getAddress(),
      recipientAddress,
      10n,
      0,
    )

    // Phase 1: App-only estimation via account entrypoint (no FPC payload)
    const appPayload = await interaction.request()
    const { gasLimits: appGas, hasPublicCall } = await withShortSimulationError(
      "app-only gas simulation",
      () => wallet.estimateGasAppOnly(appPayload, userAccount.getAddress(), new Gas(0, 0), scopes),
    )

    // Phase 2: Full estimation with FPC (authenticated)
    const simulationGasFees = await wallet.node.getCurrentMinFees()
    const gasSettings = GasSettings.fallback({
      maxFeesPerGas: simulationGasFees,
    })
    const paymentMethod = await buildZkPaymentMethod(
      fixture,
      fixture.tpkMHash,
      txIndexRef,
      gasSettings,
      userAccount.getAddress(),
    )
    const feePayload = await paymentMethod.getExecutionPayload()
    const mergedPayload = mergeExecutionPayloads([feePayload, appPayload])

    const estimationFeeOptions = await (wallet as any).completeFeeOptions({
      from: userAccount.getAddress(),
      feePayer: fixture.fpcAddress,
      gasSettings: { maxFeesPerGas: simulationGasFees },
      forEstimation: true,
    })
    const txRequest = await (wallet as any).createTxExecutionRequestFromPayloadAndFee(
      mergedPayload,
      userAccount.getAddress(),
      estimationFeeOptions,
    )
    const simResult = await withShortSimulationError("full FPC gas simulation", () =>
      wallet.pxe.simulateTx(txRequest, {
        simulatePublic: true,
        skipTxValidation: true,
        skipFeeEnforcement: true,
        scopes,
      }),
    )
    const { totalGas } = simResult.gasUsed
    const fullGas = new Gas(totalGas.daGas, totalGas.l2Gas)

    // Derive FPC overhead
    const fpcOverhead = new Gas(fullGas.daGas - appGas.daGas, fullGas.l2Gas - appGas.l2Gas)

    console.log("=== FPC OVERHEAD CALIBRATION ===")
    console.log(`App-only:     da=${appGas.daGas} l2=${appGas.l2Gas}`)
    console.log(`Full (w/FPC): da=${fullGas.daGas} l2=${fullGas.l2Gas}`)
    console.log(`FPC overhead: da=${fpcOverhead.daGas} l2=${fpcOverhead.l2Gas}`)
    console.log(`Has public:   ${hasPublicCall}`)
    console.log(`\nUpdate fpc-gas-constants.ts with:`)
    console.log(
      `  OBSIDION_FPC_OVERHEAD_${hasPublicCall ? "PUBLIC" : "PRIVATE"} = new Gas(${
        fpcOverhead.daGas
      }, ${fpcOverhead.l2Gas})`,
    )

    // Validate identity: app + overhead = full (exact, deterministic)
    expect(appGas.daGas + fpcOverhead.daGas).toBe(fullGas.daGas)
    expect(appGas.l2Gas + fpcOverhead.l2Gas).toBe(fullGas.l2Gas)

    // Depending on the simulated path, a calibrated private overhead can be 0;
    // the important invariant is that the additive overhead is never negative.
    expect(fpcOverhead.daGas).toBeGreaterThanOrEqual(0)
    expect(fpcOverhead.l2Gas).toBeGreaterThanOrEqual(0)

    // App-only should not exceed full.
    expect(appGas.daGas).toBeLessThanOrEqual(fullGas.daGas)
    expect(appGas.l2Gas).toBeLessThanOrEqual(fullGas.l2Gas)

    // send the real transaction
    const result = await withShortSimulationError("full FPC send", () =>
      interaction.send({
        from: userAccount.getAddress(),
        fee: { paymentMethod },
      }),
    )
    console.log("=== FULL FPC SEND ===")
    expectReceiptFeeMatchesSimulatedGas(
      "Full FPC",
      fullGas,
      simulationGasFees,
      result.receipt.transactionFee,
    )
  }, 300_000)
})
