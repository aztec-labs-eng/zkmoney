import {
  ContractFunctionInteraction,
  SimulateInteractionOptions,
  DeployMethod,
  SendInteractionOptions,
} from "@aztec/aztec.js/contracts"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/aztec.js/fields"
import { createAztecNodeClient, type AztecNode } from "@aztec/aztec.js/node"
import type { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { TxHash } from "@aztec/stdlib/tx"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import {
  CONTRACT_SERVICE_VERSION,
  ContractService,
  DepositContract,
  Network,
  NodeContractServiceStorage,
} from "@obsidion/sdk"
import { ObsidionWalletTest } from "@obsidion/sdk/test"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import {
  ANVIL_TEST_MNEMONIC,
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
} from "@obsidion/core/constants"
import { FPCDeployer } from "../../src/fpc/FPCDeployer.js"
import { FeeJuiceBridgeHandler } from "../../src/fpc/FeeJuiceBridgeHandler.js"

export interface FeesTestHarnessOptions {
  sponsoredFpcAddress?: string
}

export interface FeesTestHarness {
  node: AztecNode
  wallet: ObsidionWalletTest
  accounts: BaseAccount[]
  deployerAccount: BaseAccount
  recipientAccount: BaseAccount
  contractService: ContractService
  fpcDeployer: FPCDeployer
  sponsoredFeePaymentMethod: FeePaymentMethod
}

export interface FeesTestHarnessWithBridge extends FeesTestHarness {
  bridgeHandler: FeeJuiceBridgeHandler
  feeJuiceContract: FeeJuiceContract
}

export async function setupFeesTestHarness(
  options: FeesTestHarnessOptions = {},
): Promise<FeesTestHarness> {
  const node = createAztecNodeClient(AZTEC_NODE_URL)
  const wallet = await ObsidionWalletTest.create(node)

  const accountsData = await getInitialTestAccountsData()
  const accounts = await Promise.all(
    accountsData.map(async (accountData) => {
      const manager = await wallet.createSchnorrAccount(
        accountData.secret,
        accountData.salt,
        accountData.signingKey,
        accountData.type,
      )
      const completeAddress = await manager.getCompleteAddress()
      return manager.getAccountContract().getAccount(completeAddress) as BaseAccount
    }),
  )
  const deployerAccount = accounts[0]
  const recipientAccount = accounts[1]
  if (!deployerAccount || !recipientAccount) {
    throw new Error("Expected at least two initial Aztec test accounts")
  }

  const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX)

  ContractService.resetInstance()
  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    {
      useHardcodedArtifact: isLocalArtifact,
      useLocalArtifactForToken: isLocalArtifact,
    },
  )

  const fpcDeployer = new FPCDeployer(wallet as unknown as ObsidionWalletBackend, contractService)

  const sponsoredFeePaymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(
    options.sponsoredFpcAddress ?? process.env.SPONSORED_FPC_ADDRESS,
  )

  const harness: FeesTestHarness = {
    node,
    wallet,
    accounts,
    deployerAccount,
    recipientAccount,
    contractService,
    fpcDeployer,
    sponsoredFeePaymentMethod,
  }

  return harness
}

/** v5 `GasSettings.fallback` requires network `gasLimits` (reads `daGas` from it). */
export async function getSandboxGasSettings(
  node: AztecNode,
  maxFeesMultiplier = 1.5,
): Promise<GasSettings> {
  const [fees, { txsLimits }] = await Promise.all([node.getCurrentMinFees(), node.getNodeInfo()])
  return GasSettings.fallback({
    gasLimits: Gas.from(txsLimits.gas),
    maxFeesPerGas: fees.mul(maxFeesMultiplier),
  })
}

/** Sandbox-sized contract deploy — wonderland_token exceeds the per-tx DA gas cap. */
export async function deployDepositContract(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
  sendOptions?: SendInteractionOptions,
): Promise<DepositContract> {
  const preArtifact = await import(
    "../../../contracts/src/artifacts/target/deposit/deposit_contract-Deposit.json"
  )
  const artifact = loadContractArtifact(preArtifact as unknown as NoirCompiledContract)
  const result = await DepositContract.deploy(wallet, artifact).send(sendOptions ?? { from })
  return ((result as { contract?: DepositContract }).contract ?? result) as DepositContract
}

export async function setupFeesTestHarnessWithBridge(
  options: FeesTestHarnessOptions = {},
): Promise<FeesTestHarnessWithBridge> {
  const harness = await setupFeesTestHarness(options)
  const l1RpcUrl = L1_RPC_URL.LOCAL
  const l1ChainId = L1_CHAIN_ID.LOCAL
  const l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
    ANVIL_TEST_MNEMONIC,
    0,
    l1RpcUrl,
    l1ChainId,
  )
  const bridgeHandler = new FeeJuiceBridgeHandler(
    harness.wallet as unknown as ObsidionWalletBackend,
    l1Client,
    l1RpcUrl,
    l1ChainId,
  )
  const feeJuiceContract = await bridgeHandler.getFeeJuiceContractL2()

  console.log("Bridging service initialized")

  return {
    ...harness,
    bridgeHandler,
    feeJuiceContract,
  }
}

/**
 * Returns the current UTC date as a packed YYYYMMDD integer (e.g., 20260318).
 */
export function getUtcDateInt(): number {
  const now = new Date()
  return now.getUTCFullYear() * 10000 + (now.getUTCMonth() + 1) * 100 + now.getUTCDate()
}

/**
 * Returns the packed YYYYMMDD date derived from the latest L2 block timestamp.
 * This aligns with the contract's `assert_fresh_app_attest_approval`, which reads
 * the anchor block header timestamp (sourced from Anvil/L1).
 */
export async function getChainDateInt(node: AztecNode): Promise<number> {
  const header = (await node.getBlockData("latest"))?.header
  if (!header) throw new Error("No L2 block found — is the sandbox running?")
  const ts = Number(header.globalVariables.timestamp)
  const d = new Date(ts * 1000)
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate()
}

export async function profileInteraction(
  interaction: ContractFunctionInteraction | DeployMethod,
  options: SimulateInteractionOptions,
): Promise<void> {
  const result = await interaction.profile({
    ...options,
    profileMode: "gates",
    skipProofGeneration: true,
  })

  const executionNames = (await interaction.request()).calls.map((call) => call.name)
  logProfileResult(result.executionSteps, executionNames)
}

// ── Transaction inspection ──

export interface TxInspection {
  txHash: string
  transactionFee: bigint
  // On-chain effects
  nullifierCount: number
  noteHashCount: number
  l2ToL1MsgCount: number
  publicDataWriteCount: number
  // Off-chain effects
  privateLogCount: number
  publicLogCount: number
  contractClassLogCount: number
}

export async function inspectTransaction(
  txHash: TxHash,
  node: { getTxEffect(txHash: any): Promise<any> },
): Promise<TxInspection> {
  const txEffect = await node.getTxEffect(txHash)
  if (!txEffect) {
    throw new Error(`No tx effect found for ${txHash.toString()}`)
  }

  const data = txEffect.data

  const nullifierCount = data.nullifiers.filter((n: Fr) => !n.isZero()).length
  const noteHashCount = data.noteHashes.filter((n: Fr) => !n.isZero()).length
  const l2ToL1MsgCount = data.l2ToL1Msgs.filter((n: Fr) => !n.isZero()).length
  const publicDataWriteCount = data.publicDataWrites.length
  const privateLogCount = data.privateLogs.length
  const publicLogCount = data.publicLogs.length
  const contractClassLogCount = data.contractClassLogs.length
  const transactionFee = data.transactionFee.toBigInt()

  const inspection: TxInspection = {
    txHash: txHash.toString(),
    transactionFee,
    nullifierCount,
    noteHashCount,
    l2ToL1MsgCount,
    publicDataWriteCount,
    privateLogCount,
    publicLogCount,
    contractClassLogCount,
  }

  logTxInspection(inspection)
  return inspection
}

function logTxInspection(inspection: TxInspection): void {
  const colWidths = { label: 24, value: 10 }
  const totalWidth = colWidths.label + colWidths.value + 3

  console.log("\n" + "=".repeat(totalWidth))
  console.log("TX INSPECTION: " + inspection.txHash.slice(0, 18) + "…")
  console.log("=".repeat(totalWidth))
  console.log("┌" + "─".repeat(colWidths.label) + "┬" + "─".repeat(colWidths.value) + "┐")

  const rows: [string, string | number][] = [
    ["Transaction Fee", inspection.transactionFee.toString()],
    ["Nullifiers", inspection.nullifierCount],
    ["Note Hashes", inspection.noteHashCount],
    ["L2→L1 Messages", inspection.l2ToL1MsgCount],
    ["Public Data Writes", inspection.publicDataWriteCount],
    ["Private Logs", inspection.privateLogCount],
    ["Public Logs", inspection.publicLogCount],
    ["Contract Class Logs", inspection.contractClassLogCount],
  ]

  for (const [label, value] of rows) {
    const l = (" " + label).padEnd(colWidths.label)
    const v = value.toString().padStart(colWidths.value - 1) + " "
    console.log(`│${l}│${v}│`)
  }

  console.log("└" + "─".repeat(colWidths.label) + "┴" + "─".repeat(colWidths.value) + "┘")
}

// ── Execution profiling ──

function logProfileResult(
  executionSteps: { functionName: string; gateCount?: number }[],
  label: string | string[],
): void {
  let totalGateCount = 0
  const steps: { id: number; method: string; gateCount: number }[] = []

  for (const step of executionSteps) {
    steps.push({
      id: steps.length + 1,
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    })
    totalGateCount += step.gateCount ?? 0
  }

  // Create table header
  console.log("\n" + "=".repeat(80))
  console.log("EXECUTION PROFILE: ", label)
  console.log("=".repeat(80))

  // Table header
  console.log("┌─────┬──────────────────────────────────────┬─────────────┐")
  console.log("│ ID  │ Method                               │ Gate Count  │")
  console.log("├─────┼──────────────────────────────────────┼─────────────┤")

  // Table rows
  for (const step of steps) {
    const id = step.id.toString().padStart(3)
    const method = step.method.padEnd(36)
    const gateCount = step.gateCount.toString().padStart(11)
    console.log(`│ ${id} │ ${method} │ ${gateCount} │`)
  }

  // Table footer with total
  console.log("├─────┼──────────────────────────────────────┼─────────────┤")
  const totalStr = totalGateCount.toString().padStart(11)
  console.log(`│     │ TOTAL                                │ ${totalStr} │`)
  console.log("└─────┴──────────────────────────────────────┴─────────────┘")
  console.log("=".repeat(80) + "\n")
}
