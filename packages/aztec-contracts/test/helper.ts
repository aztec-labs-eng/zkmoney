import {
  AztecAddress,
  createPXEClient,
  deriveMasterIncomingViewingSecretKey,
  Fr,
  GrumpkinScalar,
  PXE,
  Schnorr,
  Logger,
  type Wallet,
  createLogger,
  EthAddress,
  AztecNode,
  L1FeeJuicePortalManager,
  AccountWallet,
  createAztecNodeClient,
} from "@aztec/aztec.js"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { AccountManager, AccountWalletWithSecretKey } from "@aztec/aztec.js"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import {
  FeeJuicePortalTestingHarnessFactory,
  GasBridgingTestHarness,
} from "./aztec/gas_portal_test_harness"
import { waitForPXE } from "@aztec/aztec.js"
import { AVM_MSM_DYN_L2_GAS, computePartialAddress, deriveKeys } from "@aztec/circuits.js"
import { createL1Clients } from "@aztec/ethereum"
import { getSchnorrAccount } from "@aztec/accounts/schnorr"
import {
  type Account,
  type Chain,
  type Hex,
  type HttpTransport,
  type PublicClient,
  type WalletClient,
  getContract,
} from "viem"
import { EmailRegistryContract } from "../src/artifacts"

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

export const setupSandbox = async () => {
  const { PXE_URL = "http://localhost:8080" } = process.env
  const pxe = createPXEClient(PXE_URL)
  const aztecNode = await createAztecNodeClient(PXE_URL)
  await waitForPXE(pxe)
  return { pxe, aztecNode }
}

export const createAccount = async (pxe: PXE) => {
  // Generate a new secret key for each wallet
  const secretKey = Fr.random()
  const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
  const accountContract = new SingleKeyAccountContract(encryptionPrivateKey)

  // Create a new AccountManager instance
  const account = new AccountManager(pxe, secretKey, accountContract)

  // Register the account and get the wallet
  const wallet = await account.register() // Returns AccountWalletWithSecretKey
  console.log("registered account")
  return { wallet, secretKey }
}

export const createSchnorrAccount = async (pxe: PXE) => {
  const secretKey = Fr.random()
  const signingPrivateKey = GrumpkinScalar.random()
  const wallet = await getSchnorrAccount(pxe, secretKey, signingPrivateKey).waitSetup()
  return { wallet, secretKey }
}

//token utils

export async function deployToken(
  adminWallet: Wallet,
  initialAdminBalance: bigint,
  logger: Logger,
  name: string,
  symbol: string,
  decimals: number,
  pxe: PXE,
) {
  logger.info(`Deploying Token contract...`)
  const secretKey = Fr.random()
  const publicKeys = deriveKeys(secretKey).publicKeys
  const deployment = TokenContract.deployWithPublicKeys(
    publicKeys,
    adminWallet,
    adminWallet.getAddress(),
    name,
    symbol,
    decimals,
  )
  const tokenInstance = deployment.getInstance()
  await pxe.registerAccount(secretKey, computePartialAddress(tokenInstance))
  const contract = await deployment.send().deployed()

  if (initialAdminBalance > 0n) {
    // Minter is minting to herself so contract as minter is the same as contract as recipient
    await mintTokensToPrivate(contract, adminWallet, adminWallet.getAddress(), initialAdminBalance)
  }

  logger.info("L2 contract deployed")

  return contract
}

export async function mintTokensToPrivate(
  token: TokenContract,
  minterWallet: Wallet,
  recipient: AztecAddress,
  amount: bigint,
) {
  const tokenAsMinter = await TokenContract.at(token.address, minterWallet)
  const from = minterWallet.getAddress() // we are setting from to minter here because of TODO(#9887)
  await tokenAsMinter.methods.mint_to_private(from, recipient, amount).send().wait()
}

export async function expectTokenBalance(
  wallet: Wallet,
  token: TokenContract,
  owner: AztecAddress,
  expectedBalance: bigint,
  logger: Logger,
) {
  // Then check the balance
  const contractWithWallet = await TokenContract.at(token.address, wallet)
  const balance = await contractWithWallet.methods
    .balance_of_private(owner)
    .simulate({ from: owner })
  logger.info(`Account ${owner} balance: ${balance}`)
  expect(balance).toBe(expectedBalance)
}

export class FeesTest {
  public feeJuiceBridgeTestHarness!: GasBridgingTestHarness
  public feeJuiceContract!: FeeJuiceContract
  public logger: Logger
  public coinbase!: EthAddress
  public pxe!: PXE
  public publicClient!: PublicClient<HttpTransport, Chain>
  public walletClient!: WalletClient<HttpTransport, Chain, Account>
  public feeJuiceAddress!: AztecAddress
  public aliceWallet!: AccountWallet
  public aztecNode!: AztecNode
  public sequencerAddress!: AztecAddress
  public aliceAddress!: AztecAddress

  constructor() {
    this.logger = createLogger(`fee_test`)
  }

  async initialize(
    pxe: PXE,
    _aztecNode: AztecNode,
    l1RpcUrl: string,
    _chainId: number,
    aliceWallet: AccountWallet,
  ) {
    this.pxe = pxe
    this.aliceWallet = aliceWallet
    // Create L1 clients
    const { publicClient, walletClient } = createL1Clients(l1RpcUrl, MNEMONIC)
    this.publicClient = publicClient
    this.walletClient = walletClient

    // Get protocol contract addresses from PXE
    const { protocolContractAddresses } = await this.pxe.getPXEInfo()
    this.feeJuiceAddress = protocolContractAddresses.feeJuice

    this.feeJuiceBridgeTestHarness = await FeeJuicePortalTestingHarnessFactory.create({
      aztecNode: this.aztecNode,
      pxeService: pxe,
      publicClient: publicClient,
      walletClient: walletClient,
      wallet: this.aliceWallet,
      logger: this.logger,
    })

    // Initialize FeeJuice contract instance with the wallet
    this.feeJuiceContract = await FeeJuiceContract.at(this.feeJuiceAddress, this.aliceWallet)
  }

  public async initializeSequencer(pxe: PXE) {
    // Use Alice's address as the sequencer (same as main repo tests)
    this.sequencerAddress = this.aliceAddress

    // Set the sequencer address in node config
    await this.aztecNode.setConfig({
      feeRecipient: this.sequencerAddress,
    })
  }

  async bridgeFeeJuiceOnL1(
    amount: bigint,
    recipient: AztecAddress,
    mint = false,
    wait = false,
    interval = 5000,
  ) {
    // Create portal manager for L1 interactions
    const portal = await L1FeeJuicePortalManager.new(
      this.pxe,
      this.publicClient,
      this.walletClient,
      this.logger,
    )

    // Bridge tokens from L1 to L2
    const { claimAmount, claimSecret, messageHash, messageLeafIndex } =
      await portal.bridgeTokensPublic(recipient, amount, mint)

    console.log(
      mint
        ? `Minted ${claimAmount} fee juice on L1 and pushed to L2 portal`
        : `Bridged ${claimAmount} fee juice to L2 portal`,
    )

    console.log(
      `claimAmount=${claimAmount}, claimSecret=${claimSecret}, messageHash=${messageHash}, messageLeafIndex=${messageLeafIndex}`,
    )

    console.log(`Note: You need to wait for two L2 blocks before pulling them from the L2 side`)

    if (wait) {
      console.log(`Polling every ${interval / 1000}s for L1->L2 message inclusion...`)
      await this.waitForMessageInclusion(messageHash, claimSecret, interval)
    }

    return { claimAmount, claimSecret, messageLeafIndex }
  }

  private async waitForMessageInclusion(messageHash: string, claimSecret: Fr, interval: number) {
    let witness
    while (!witness) {
      // Wait for the specified interval
      await new Promise((resolve) => setTimeout(resolve, interval))

      try {
        witness = await this.pxe.getL1ToL2MembershipWitness(
          this.feeJuiceAddress,
          Fr.fromHexString(messageHash),
          claimSecret,
        )
      } catch (err) {
        console.log(`Error getting witness: ${err}`)
      }

      if (!witness) {
        console.log(`No L1->L2 message found, checking again in ${interval / 1000}s...`)
      }
    }

    console.log(`Message included on L2. You can now consume it on L2.`)
  }

  //   async mintAndBridgeFeeJuice(address: AztecAddress, amount: bigint) {
  //     const claim = await this.feeJuiceBridgeTestHarness.prepareTokensOnL1(amount, address)
  //     const { claimSecret: secret, messageLeafIndex: index } = claim
  //     await this.feeJuiceContract.methods.claim(address, amount, secret, index).send().wait()
  //   }

  async getGasBalance() {}

  //   async fundL1Account() {
  //     // Get accounts from the L1 node
  //     const accounts = await this.publicClient.getAddresses()
  //     const fundingAccount = accounts[0] // Usually the first account has funds in test environment

  //     // Get the address we need to fund
  //     const addressToFund = await this.walletClient.getAddress()

  //     // Send 1 ETH to cover gas costs
  //     await this.walletClient.sendTransaction({
  //       account: fundingAccount,
  //       to: addressToFund,
  //       value: 1000000000000000000n, // 1 ETH
  //     })

  //     this.logger.info(`Funded L1 account ${addressToFund} with 1 ETH`)
  //   }

  async bridgeFeeJuiceToContract(amount: bigint, contractAddress: AztecAddress) {
    this.logger.info(`Bridging ${amount} fee juice to contract ${contractAddress}...`)

    try {
      const { claimAmount, claimSecret, messageLeafIndex } = await this.bridgeFeeJuiceOnL1(
        amount,
        contractAddress,
        true,
        true,
        5000,
      )

      this.logger.info("Bridge complete, forcing block creation...")
      await this.feeJuiceContract.methods.check_balance(0n).send().wait()
      await this.feeJuiceContract.methods.check_balance(0n).send().wait()

      this.logger.info("Claiming tokens...")
      await this.feeJuiceContract.methods
        .claim(contractAddress, claimAmount, claimSecret, messageLeafIndex)
        .send()
        .wait()

      const balance = await this.feeJuiceContract.methods
        .balance_of_public(contractAddress)
        .simulate()

      this.logger.info(`Bridging complete. Contract balance: ${balance}`)
      return balance
    } catch (error) {
      this.logger.error("Error bridging fee juice:", error)
      throw error
    }
  }
}

export async function deployRegistry(pxe: PXE, deployer: AccountWalletWithSecretKey) {
  let emailRegistrySecretKey = Fr.random()
  let emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys
  const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
    emailRegistryPublicKeys,
    deployer,
    deployer.getAddress(),
  )
  const emailRegistry = await emailRegistryDeployment.send().deployed()
  console.log("emailRegistry", emailRegistry)
  const emailRegistryAddress = emailRegistry.address
  const nonce = 6
  return { emailRegistry, emailRegistryAddress, nonce }
}

export async function advanceBlockBy2(pxe: PXE) {
  try {
    const marvin = await createAccount(pxe)
    const darrel = await createAccount(pxe)
  } catch (error) {
    console.log("error", error)
  }
}
