import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Logger } from "@aztec-labs/foundation/log"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import {
  Contract,
  DefaultWaitOpts,
  type SendInteractionOptions,
} from "@aztec-labs/aztec.js/contracts"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { type Account, type BaseAccount, NO_FROM } from "@aztec-labs/aztec.js/account"
import { ContractInitializationStatus } from "@aztec-labs/aztec.js/wallet"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import {
  ContractService,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  NodeContractServiceStorage,
  type TestTokenContract,
  Network,
  type ObsidionWallet,
  sendEmptyTxs,
  waitForSandboxL1ToL2Message,
  type EmptyTxFeePaymentMethod,
} from "../../src/index.js"
import { ObsidionWalletTest, pxeDataDirectory } from "../../src/obsidion/ObsidionWalletTest.js"
import { assert } from "ts-essentials"
import dotenv from "dotenv"
import type { PXE, PXECreationOptions } from "@aztec-labs/pxe/server"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import { SANDBOX_URL } from "./constants.js"
import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { waitForTx } from "@aztec-labs/aztec.js/node"
import { sharedProgress, sharedStack } from "@obsidion/e2e-harness/suite-client"
import { sandboxTokenImmutables } from "./oxide/sandboxTokenImmutables.js"
dotenv.config()

export const getTokenArtifact = async () => {
  const artifactJson = await import(
    "../../../contracts/src/artifacts/target/test_token/test_token-TestToken.json"
  )

  const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
  return artifact
}

export interface TestSetupResult {
  node: AztecNode
  pxe: PXE
  wallet: ObsidionWalletTest
  accounts: BaseAccount[]
  secretKeys: Fr[]
  contractService: ContractService
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
}

const lightNode = (globalThis as { __lightNode?: AztecNode }).__lightNode
const pxeRun = lightNode ? `-${Math.random().toString(16).slice(2, 10)}` : ""
export const getTestNode = (): AztecNode => lightNode ?? createAztecNodeClient(SANDBOX_URL)
export const testPxeDirectory = async (node: AztecNode = getTestNode()) =>
  pxeDataDirectory(
    `pxe-${(await node.getL1ContractAddresses()).rollupAddress}-${
      process.env.VITEST_POOL_ID ?? "0"
    }${pxeRun}`,
  )

export const setupTest = async (pxeOptions?: PXECreationOptions): Promise<TestSetupResult> => {
  DefaultWaitOpts.interval = 0.05
  const node = await getTestNode()
  const wallet = await ObsidionWalletTest.create(
    node,
    {
      dataDirectory: sharedStack() ? process.env.E2E_PXE_DIRECTORY! : await testPxeDirectory(node),
    },
    pxeOptions,
    {
      contractService: (node, pxe) =>
        new ContractService(
          new NodeContractServiceStorage(Network.SANDBOX),
          node,
          pxe,
          Network.SANDBOX,
          {
            source: "local-ledger",
            oxideEnvProfile: null,
          },
        ),
      tokenImmutables: sandboxTokenImmutables,
    },
  )
  const contractService = wallet.contractService
  const accountsData = sharedStack()
    ? Array.from({ length: 3 }, () => ({
        secret: Fr.random(),
        salt: Fr.random(),
        signingKey: undefined,
        type: "schnorr_initializerless" as const,
      }))
    : await getInitialTestAccountsData()
  const secretKeys: Fr[] = []
  const managers = await Promise.all(
    accountsData.map(async (accountData) => {
      secretKeys.push(accountData.secret)
      return wallet.createSchnorrAccount(
        accountData.secret,
        accountData.salt,
        accountData.signingKey,
        accountData.type,
      )
    }),
  )
  const accounts = await Promise.all(
    managers.map(
      async (manager) =>
        manager.getAccountContract().getAccount(await manager.getCompleteAddress()) as BaseAccount,
    ),
  )
  await wallet.setAccounts(accounts)

  const sponsoredFPCInstance = await getSponsoredFPCInstance()

  console.log("registering sponsored fpc contract...")
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(sponsoredFPCInstance)

  const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  const { txsLimits } = await node.getNodeInfo()
  const gasSettings = GasSettings.fallback({
    maxFeesPerGas: await node.getCurrentMinFees(),
    gasLimits: Gas.from(txsLimits.gas),
  })
  for (const [i, manager] of managers.entries()) {
    if (accountsData[i]?.type === "schnorr_initializerless") continue
    const address = manager.address
    const meta = await wallet.getContractMetadata(address)
    if (meta.initializationStatus === ContractInitializationStatus.INITIALIZED) continue
    const instance = await manager.getInstance()
    const deployMethod = await manager.getDeployMethod()
    const deploySendOptions = {
      from: NO_FROM,
      universalDeploy: true,
      contractAddressSalt: instance.salt,
      fee: { paymentMethod: sponsoredFeePaymentMethod, gasSettings },
    }
    await deployMethod.send(deploySendOptions)
  }

  return {
    node,
    pxe: wallet.pxe,
    wallet,
    accounts,
    secretKeys,
    contractService,
    sponsoredFeePaymentMethod,
  }
}

type Primary = { node: AztecNode; contractService: ContractService }

export const additionalWallet = (
  { node, contractService }: Primary,
  dataDirectory: string,
  options: { proverEnabled?: boolean } = {},
) =>
  ObsidionWalletTest.create(node, { dataDirectory, ...options }, undefined, {
    contractService: () => contractService,
    tokenImmutables: sandboxTokenImmutables,
  })

export const setupAdditionalPXE = async (
  primary: Primary,
  dataDirectory?: string,
  options: { proverEnabled?: boolean } = {},
): Promise<{
  wallet: ObsidionWalletTest
  accounts: BaseAccount[]
  secretKeys: Fr[]
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
}> => {
  const wallet = await additionalWallet(
    primary,
    dataDirectory ?? `pxe-${process.env.VITEST_POOL_ID ?? "0"}-${Date.now()}`,
    options,
  )

  const accountsData = await getInitialTestAccountsData()
  const secretKeys: Fr[] = []
  const accounts = await Promise.all(
    accountsData.map(async (accountData) => {
      secretKeys.push(accountData.secret)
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
  await wallet.setAccounts(accounts)

  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(sponsoredFPCInstance)

  const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  return {
    wallet,
    accounts,
    secretKeys,
    sponsoredFeePaymentMethod,
  }
}

export const compBigIntArrayAndBuffer = (bgArray: bigint[], buffer: Buffer) => {
  const strArray1 = bgArray.map((bigint) => bigint.toString())
  const strArray2 = Array.from(buffer).map((value) => value.toString())

  console.log("strArray1: ", strArray1)
  console.log("strArray2: ", strArray2)

  let result = true
  for (let i = 0; i < strArray1.length; i++) {
    if (strArray1[i] != strArray2[i]) {
      result = false
    }
  }

  return result
}

export async function deployTestToken(
  adminWallet: ObsidionWalletTest,
  adminAddress: AztecAddress,
  minterAddress: AztecAddress,
  recipientAddress: AztecAddress,
  initialAdminBalance: bigint,
  logger?: Logger,
  name: string = "Test Token",
  symbol: string = "TT",
  decimals: bigint = 18n,
  options?: SendInteractionOptions,
) {
  console.log("deploying token contract...")
  if (logger) {
    logger.info(`Deploying Token contract...`)
  }

  const sendOptions = options ?? (await adminWallet.getDefaultSendOptions(adminAddress))

  const tokenArtifact = await getTokenArtifact()

  const deployment = Contract.deploy(
    adminWallet,
    tokenArtifact,
    [name, symbol, decimals, minterAddress],
    "constructor",
  )

  console.log("deployment created")

  let contract: TestTokenContract
  try {
    const deployResult = await deployment.send(sendOptions)
    contract = deployResult.contract as TestTokenContract
  } catch (err) {
    console.error("DEPLOY SEND FAILED\n", err instanceof Error ? err.stack : err)
    throw err
  }

  console.log("contract deployed")

  if (initialAdminBalance > 0n) {
    console.log("minting tokens to private")
    await mintTokensToPrivate(
      contract,
      adminWallet,
      recipientAddress,
      initialAdminBalance,
      sendOptions,
    )
  }

  if (logger) {
    logger.info("L2 contract deployed")
  }

  return { contract, instance: await deployment.getInstance(), artifact: tokenArtifact }
}

export async function mintTokensToPrivate(
  token: Contract,
  minterWallet: Wallet,
  recipient: AztecAddress,
  amount: bigint,
  options: SendInteractionOptions,
) {
  const tokenArtifact = await getTokenArtifact()
  const tokenAsMinter: TestTokenContract = (await Contract.at(
    token.address,
    tokenArtifact,
    minterWallet,
  )) as TestTokenContract
  assert(tokenAsMinter, "Token contract not found")
  if (!tokenAsMinter.methods) {
    throw new Error("Token contract methods not available")
  }

  await tokenAsMinter.methods.mint_to_private(recipient, amount).send(options)
}

export async function waitForPaylinkDepositMined(
  node: AztecNode,
  paylinkParams: { txHash: string },
): Promise<void> {
  const txHash = new TxHash(Fr.fromString(paylinkParams.txHash))
  await waitForTx(node, txHash)
}

export function calculateTotalGates(profileResult: {
  executionSteps?: { gateCount?: number }[]
}): number {
  let totalGates = 0

  if (profileResult && profileResult.executionSteps) {
    for (const step of profileResult.executionSteps) {
      if (step.gateCount) {
        totalGates += step.gateCount
      }
    }
  }

  return totalGates
}

export async function advanceChain(
  wallet: ObsidionWallet,
  account: Account,
  feePaymentMethod?: EmptyTxFeePaymentMethod,
): Promise<void> {
  if (sharedStack()) await sharedProgress()
  else await sendEmptyTxs(wallet, account, 1, feePaymentMethod)
}

export async function waitForBridgeMessage(
  node: AztecNode,
  messageHash: Fr,
  { timeoutSeconds = 120 }: { timeoutSeconds?: number } = {},
): Promise<void> {
  if (!sharedStack()) {
    await waitForSandboxL1ToL2Message(node, messageHash, { timeoutSeconds })
    return
  }
  const deadline = Date.now() + timeoutSeconds * 1000
  while (!(await isL1ToL2MessageReady(node as never, messageHash as never))) {
    if (Date.now() > deadline) throw new Error("L1→L2 message did not become consumable")
    await sharedProgress()
  }
}
