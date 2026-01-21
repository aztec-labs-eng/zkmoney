import { expect } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { Fr } from "@aztec/aztec.js/fields"
import { Logger } from "@aztec/foundation/log"
import { type Wallet } from "@aztec/aztec.js/wallet"
import { AztecNode } from "@aztec/aztec.js/node"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { Contract, DeployOptions } from "@aztec/aztec.js/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { SchnorrAccountContract } from "@aztec/accounts/schnorr"
import { ContractService } from "../../src/services/contractService/ContractService.js"
import {
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  IContractServiceStorage,
  NodeContractServiceStorage,
  TokenContract,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { assert } from "ts-essentials"
import dotenv from "dotenv"
import { createPXE, getPXEConfig, PXE } from "@aztec/pxe/server"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { GasSettings } from "@aztec/stdlib/gas"
import { SANDBOX_URL } from "./constants.js"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
dotenv.config()

// Local imports
export const getTokenArtifact = async () => {
  // if (process.env.USE_LOCAL_ARTIFACT === "true") {
  //   console.log("loading artifact from local token")
  const artifactJson = await import(
    "../../src/artifacts/target/wonderland_token/token_contract-Token.json"
  )

  const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
  return artifact
  // } else {
  // console.log("loading artifact from wonderland")
  // const artifact = await import("@defi-wonderland/aztec-standards/current/artifacts/Token.js")
  // return artifact.TokenContractArtifact
  // }
}

const getDripperArtifact = async () => {
  // const artifactJson = await import("../../src/artifacts/target/dripper/dripper-Dripper.json")
  // const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
  const artifact = (await import("@defi-wonderland/aztec-standards/current/artifacts/Dripper.js"))
    .DripperContractArtifact
  return artifact
}

export interface TestSetupResult {
  node: AztecNode
  pxe: PXE
  wallet: ObsidionWalletTest
  accounts: AccountWithSecretKey[]
  contractService: ContractService
  feePaymentMethod: SponsoredFeePaymentMethod
  deployOptions: DeployOptions
}

export const setupTest = async (
  // disable this if you test obsidion account's entrypoint logic
  simulatedSimulations: boolean = true,
): Promise<TestSetupResult> => {
  const node = createAztecNodeClient(SANDBOX_URL)
  const wallet = await ObsidionWalletTest.create(node)
  if (simulatedSimulations) {
    wallet.enableSimulatedSimulations()
  }
  const accountsData = await getInitialTestAccountsData()
  const accounts = await Promise.all(
    accountsData.map(async (accountData) => {
      const account = await (
        await wallet.createSchnorrAccount(accountData.secret, accountData.salt)
      ).getAccount()
      await wallet.setAccounts([account])
      return account
    }),
  )

  const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")

  // clear the contract service instance if exits
  ContractService.resetInstance()

  const contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, "sandbox", {
    useHardcodedArtifact: isLocalArtifact,
    useLocalArtifactForToken: isLocalArtifact,
  })

  const sponsoredFPCInstance = await getSponsoredFPCInstance()

  console.log("registering sponsored fpc contract...")
  await wallet.pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })

  const feePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  // set sponsored fpc as fpc so wallet.getDefaultPaymentOptions() uses obsidion deployer fpc.
  await contractService.setContractAddress(
    DEFAULT_CONTRACTS.obsidionDeployerFPC,
    sponsoredFPCInstance.address,
  )

  return {
    node,
    pxe: wallet.pxe,
    wallet,
    accounts,
    contractService,
    feePaymentMethod,
    deployOptions: {
      from: accounts[0].getAddress(),
      fee: { paymentMethod: feePaymentMethod },
    },
  }
}

/**
 * Setup an additional PXE that shares the same node.
 * Useful for two-PXE testing scenarios (e.g., user PXE + admin PXE).
 *
 * @param node - The shared AztecNode from the primary setup
 * @param simulatedSimulations - Whether to enable simulated simulations
 * @param dataDirectory - Optional unique data directory (defaults to pxe-{timestamp})
 */
export const setupAdditionalPXE = async (
  node: AztecNode,
  simulatedSimulations: boolean = true,
  dataDirectory?: string,
): Promise<{
  wallet: ObsidionWalletTest
  deployer: AccountWithSecretKey
  feePaymentMethod: SponsoredFeePaymentMethod
  deployOptions: DeployOptions
}> => {
  // Create a new PXE with a unique data directory
  const wallet = await ObsidionWalletTest.create(node, {
    dataDirectory: dataDirectory ?? `pxe-${Date.now()}`,
  })

  if (simulatedSimulations) {
    wallet.enableSimulatedSimulations()
  }

  // Get initial test accounts - use the same accounts data for consistency
  const accountsData = await getInitialTestAccountsData()
  const deployerData = accountsData[0]
  const deployer = await (
    await wallet.createSchnorrAccount(deployerData.secret, deployerData.salt)
  ).getAccount()
  await wallet.setAccounts([deployer])

  // Register sponsored FPC
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  await wallet.pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })

  const feePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  return {
    wallet,
    deployer,
    feePaymentMethod,
    deployOptions: {
      from: deployer.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
    },
  }
}

export const getContractService = async (
  wallet: ObsidionWalletTest,
  obsidionDeployerFPC?: AztecAddress,
) => {
  const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"
  const storage = new NodeContractServiceStorage("0.4.0", "sandbox")

  // clear the contract service instance if exits
  ContractService.resetInstance()

  const contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, "sandbox", {
    useHardcodedArtifact: isLocalArtifact,
    useLocalArtifactForToken: isLocalArtifact,
  })

  if (obsidionDeployerFPC) {
    contractService.setContractAddress("obsidionDeployerFPC", obsidionDeployerFPC)
  }

  const sponsoredFPCInstance = await getSponsoredFPCInstance()

  console.log("registering sponsored fpc contract...")
  await wallet.pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })

  return contractService
}

const MNEMONIC = "test test test test test test test test test test test junk"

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

//make the PXE URL dynamic for multiple PXEs running on the same machine
//can make the node instance later
export const setupSandbox = async (
  nodeUrl: string,
): Promise<{ pxe: PXE; node: AztecNode; feePaymentMethod: SponsoredFeePaymentMethod }> => {
  console.log("setting up sandbox...")
  const node = await createAztecNode(nodeUrl)
  const pxeConfig = getPXEConfig()
  pxeConfig.proverEnabled = false
  const pxe = await createPXE(node, pxeConfig)

  // register sponsorred fpc into pxe
  const sponsoredFPCInstance = await getSponsoredFPCInstance()

  console.log("registering sponsored fpc contract...")
  await pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })

  const sponsoredFPCMetadata = await pxe.getContractMetadata(sponsoredFPCInstance.address)
  if (!sponsoredFPCMetadata.contractInstance) {
    throw new Error("Sponsored FPC contract not registered")
  }

  const feePaymentMethod = new SponsoredFeePaymentMethod(sponsoredFPCInstance.address)

  return { pxe, node, feePaymentMethod }
}

export const createAztecNode = async (pxeUrl: string): Promise<AztecNode> => {
  const aztecNode = await createAztecNodeClient(pxeUrl)
  return aztecNode
}

export const createAccountWithoutSecretKey = async (wallet: Wallet) => {
  // Generate a new secret key for each wallet
  const secretKey = Fr.random()
  const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
  const accountContract = new SchnorrAccountContract(encryptionPrivateKey)

  // Use the AccountManager.create static factory method with optional salt
  const account = await AccountManager.create(wallet, secretKey, accountContract)

  console.log("registered account")
  return account
}

export const createAccount = async (
  wallet: Wallet,
): Promise<{ account: AccountWithSecretKey; secretKey: Fr }> => {
  // Generate a new secret key for each wallet
  const secretKey = Fr.random()
  const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
  const accountContract = new SingleKeyAccountContract(encryptionPrivateKey)

  // Create a new AccountManager instance
  const account = await AccountManager.create(wallet, secretKey, accountContract)

  console.log("registered account")
  return { account: await account.getAccount(), secretKey }
}

export const getAccount = async (wallet: Wallet, secretKey: Fr) => {
  // Generate a new secret key for each wallet
  const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
  const accountContract = new SingleKeyAccountContract(encryptionPrivateKey)

  // Create a new AccountManager instance
  const account = await AccountManager.create(wallet, secretKey, accountContract)

  return await account.getAccount()
}

export async function deployToken(
  adminWallet: Wallet,
  adminAddress: AztecAddress,
  recipientAddress: AztecAddress,
  initialAdminBalance: bigint,
  logger: Logger | undefined,
  name: string,
  symbol: string,
  decimals: bigint,
  options: SendInteractionOptions,
) {
  console.log("deploying token contract...")
  if (logger) {
    logger.info(`Deploying Token contract...`)
  }

  const tokenArtifact = await getTokenArtifact()

  const deployment = Contract.deploy(
    adminWallet,
    tokenArtifact,
    [name, symbol, decimals, adminAddress, adminAddress],
    "constructor_with_minter",
  )

  console.log("deployment created")

  let contract: TokenContract
  try {
    contract = (await deployment.send(options).deployed()) as TokenContract
  } catch (err) {
    console.error("DEPLOY SEND FAILED\n", err instanceof Error ? err.stack : err)
    throw err
  }

  console.log("contract deployed")

  if (initialAdminBalance > 0n) {
    console.log("minting tokens to private")
    // Minter is minting to herself so contract as minter is the same as contract as recipient
    await mintTokensToPrivate(contract, adminWallet, recipientAddress, initialAdminBalance, options)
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
  const tokenAsMinter: TokenContract = (await Contract.at(
    token.address,
    tokenArtifact,
    minterWallet,
  )) as TokenContract
  assert(tokenAsMinter, "Token contract not found")
  if (!tokenAsMinter.methods) {
    throw new Error("Token contract methods not available")
  }

  await (tokenAsMinter.methods as any).mint_to_private(recipient, amount).send(options).wait()
}

export function calculateTotalGates(profileResult: any): number {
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

export async function expectTokenBalance(
  wallet: Wallet,
  token: TokenContract,
  owner: AztecAddress,
  expectedBalance: bigint,
  logger: Logger,
) {
  const tokenArtifact = await getTokenArtifact()
  // Then check the balance
  const contractWithWallet = await TokenContract.at(token.address, tokenArtifact, wallet)
  const balance = await contractWithWallet.methods
    .balance_of_private(owner)
    .simulate({ from: owner })
  logger.info(`Account ${owner} balance: ${balance}`)
  expect(balance).toBe(expectedBalance)
}
