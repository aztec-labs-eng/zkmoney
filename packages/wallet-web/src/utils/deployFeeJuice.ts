//When testing locally, this will auto deploy.
//when testing on testnet/ our hosted pxe, this will be already deployed.
//make one of these for deploying the registry account
//make one for the fee paying contract.
//that should be the task of the week.

//these contracts should be deployed in another pxe instance, this
//will replicate the real world.
//cannot do this for the testing at the minute.

import {
  AccountWalletWithSecretKey,
  AztecAddress,
  createPXEClient,
  Fr,
  PXE,
  L1FeeJuicePortalManager,
  createLogger,
  waitForPXE,
  GrumpkinScalar,
  deriveKeys,
  SendMethodOptions,
  FeeJuicePaymentMethod,
  EthAddress,
  Logger,
} from "@aztec/aztec.js"
import { getSchnorrAccount } from "@aztec/accounts/schnorr"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { ObsidionSponsorContract, ObsidionSponsorContractArtifact } from "src/backend"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { AccountManager, deriveMasterIncomingViewingSecretKey } from "@aztec/aztec.js"
import {
  createPublicClient,
  createWalletClient,
  http,
  PublicClient,
  WalletClient,
  HttpTransport,
  Chain,
  Account,
  getAddress,
} from "viem"
import { foundry } from "viem/chains"
import { mnemonicToAccount } from "viem/accounts"

//everything is done on one pxe for now.

const MONEYMONEY = 10000000000000000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"
const logger = createLogger("FeeJuice")

export class FeeJuiceDeployer {
  private pxe: PXE
  private logger: Logger
  private obsidionAccount: AccountWalletWithSecretKey | null = null
  private feeJuiceContract: FeeJuiceContract | null = null

  constructor(pxe: PXE) {
    this.pxe = pxe
    this.logger = createLogger("FeeJuice")
  }

  async deployAndFundFeeJuice() {
    // Create obsidion account
    this.obsidionAccount = await this.createObsidionAccount()

    const {
      feeJuiceAddress,
      feeJuicePortalAddress,
      feeTokenL1,
      walletClient,
      publicClient,
      portalManager,
      obsidionFeeJuiceContract,
    } = await this.fundObsdionAccount()

    this.feeJuiceContract = obsidionFeeJuiceContract

    const fpcContract = await this.deployObsidionSponsor()

    await this.fundObsidionSponsor(
      fpcContract,
      feeJuiceAddress,
      feeJuicePortalAddress,
      feeTokenL1,
      walletClient,
      publicClient,
      portalManager,
      MONEYMONEY,
    )

    // Store addresses in localStorage
    localStorage.setItem("feeJuiceAddress", feeJuiceAddress.toString())
    localStorage.setItem("fpcAddress", fpcContract.address.toString())
    localStorage.setItem("portalAddress", feeJuicePortalAddress.toString())
    localStorage.setItem("obsidionAccount", this.obsidionAccount.toString())
    localStorage.setItem("obsidianAddress", this.obsidionAccount.getAddress().toString())

    return {
      obsidionAccount: this.obsidionAccount,
      feeJuiceAddress,
      feeJuicePortalAddress,
      feeJuiceContract: this.feeJuiceContract,
    }
  }

  private async createObsidionAccount() {
    const secretKey = Fr.random()
    const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
    const accountContract = new SingleKeyAccountContract(encryptionPrivateKey)

    const account = await AccountManager.create(this.pxe, secretKey, accountContract)
    const wallet = await account.register()

    localStorage.setItem("obsidionAccountAddress", wallet.getAddress().toString())

    this.logger.info("Obsidion account created:", {
      address: wallet.getAddress().toString(),
    })

    return wallet
  }

  private getL1WalletClient(rpcUrl: string, index = 0) {
    const hdAccount = mnemonicToAccount(MNEMONIC, { addressIndex: index })
    return createWalletClient({
      account: hdAccount,
      chain: foundry,
      transport: http(rpcUrl),
    })
  }

  async getFeeJuiceBalance(address: AztecAddress) {
    if (!this.feeJuiceContract) {
      throw new Error("FeeJuice contract not initialized")
    }
    const balance = await this.feeJuiceContract.methods.balance_of_public(address).simulate()
    return balance
  }

  private async waitForMessageInclusion(
    feeJuiceAddress: AztecAddress,
    messageHash: string,
    claimSecret: Fr,
    interval = 5000,
  ) {
    let witness
    while (!witness) {
      await new Promise((resolve) => setTimeout(resolve, interval))
      try {
        witness = await this.pxe.getL1ToL2MembershipWitness(
          feeJuiceAddress,
          Fr.fromHexString(messageHash),
          claimSecret,
        )
      } catch (err) {
        this.logger.info(`Error getting witness: ${err}`)
      }
      if (!witness) {
        this.logger.info(`No L1->L2 message found, checking again in ${interval / 1000}s...`)
      }
    }
    this.logger.info("Message included on L2")
  }

  private async fundObsdionAccount() {
    if (!this.obsidionAccount) {
      throw new Error("Obsidion account not initialized")
    }

    // Get contract addresses
    const { protocolContractAddresses, l1ContractAddresses } = await this.pxe.getNodeInfo()
    const feeJuiceAddress = protocolContractAddresses.feeJuice
    const feeJuicePortalAddress = l1ContractAddresses.feeJuicePortalAddress
    const feeTokenL1 = l1ContractAddresses.feeJuiceAddress

    // Setup L1 clients
    const rpcUrl = "http://localhost:8545" //needs to be dynamic, based on prod environment
    const walletClient = this.getL1WalletClient(rpcUrl)
    const publicClient = createPublicClient({
      chain: foundry,
      transport: http(rpcUrl),
    })

    // Create portal manager
    const portalManager = new L1FeeJuicePortalManager(
      feeJuicePortalAddress,
      feeTokenL1,
      publicClient,
      walletClient,
      this.logger,
    )

    // Bridge tokens from L1 to L2
    const { claimAmount, claimSecret, messageHash, messageLeafIndex } =
      await portalManager.bridgeTokensPublic(this.obsidionAccount.getAddress(), MONEYMONEY, true)

    this.logger.info("Waiting for L1->L2 message inclusion...")
    await this.waitForMessageInclusion(feeJuiceAddress, messageHash, claimSecret)

    // Initialize the contract instance with obsidion account - this will be our single source of truth
    const obsidionFeeJuiceContract = await FeeJuiceContract.at(
      feeJuiceAddress,
      this.obsidionAccount,
    )
    this.feeJuiceContract = obsidionFeeJuiceContract // Store the instance

    // Use this.feeJuiceContract from now on
    await this.feeJuiceContract.methods.check_balance(0n).send().wait()
    await this.feeJuiceContract.methods.check_balance(0n).send().wait()

    try {
      await this.feeJuiceContract.methods.set_portal(feeJuicePortalAddress).send().wait()
    } catch (error) {
      this.logger.info("Portal already set or other error occurred:", error)
    }

    await this.feeJuiceContract.methods
      .claim(this.obsidionAccount.getAddress(), claimAmount, claimSecret, messageLeafIndex)
      .send()
      .wait()

    const balance = await this.feeJuiceContract.methods
      .balance_of_public(this.obsidionAccount.getAddress())
      .simulate()

    this.logger.info(`Obsidion account funded with ${balance.toString()} fee juice`)

    return {
      feeJuiceAddress,
      feeJuicePortalAddress,
      feeTokenL1,
      walletClient,
      publicClient,
      portalManager,
      obsidionFeeJuiceContract: this.feeJuiceContract, // Return the stored instance
    }
  }

  private async deployObsidionSponsor() {
    if (!this.obsidionAccount) {
      throw new Error("Obsidion account not initialized")
    }

    const fpcKeys = Fr.random()
    const fpcPublicKeys = (await deriveKeys(fpcKeys)).publicKeys
    const fpcContractDeployment = ObsidionSponsorContract.deployWithPublicKeys(
      fpcPublicKeys,
      this.obsidionAccount,
      this.obsidionAccount.getAddress(),
    )

    const paymentMethod = new FeeJuicePaymentMethod(this.obsidionAccount.getAddress())
    const options: SendMethodOptions = {
      fee: { paymentMethod },
    }

    const fpcContract = await fpcContractDeployment.send(options).deployed()
    return fpcContract
  }

  private async fundObsidionSponsor(
    obsidionSponsorContract: ObsidionSponsorContract,
    feeJuiceAddress: AztecAddress,
    feeJuicePortalAddress: EthAddress,
    feeTokenL1: EthAddress,
    walletClient: WalletClient<HttpTransport, Chain, Account>,
    publicClient: PublicClient<HttpTransport, Chain>,
    portalManager: L1FeeJuicePortalManager,
    amount: bigint,
  ) {
    if (!this.feeJuiceContract) {
      throw new Error("FeeJuice contract not initialized")
    }

    try {
      const { claimAmount, claimSecret, messageLeafIndex } = await this.bridgeFeeJuiceOnL1(
        amount,
        obsidionSponsorContract.address,
        true,
        true,
        5000,
        publicClient,
        walletClient,
        feeJuiceAddress,
      )

      this.logger.info("Bridge complete, forcing block creation...")
      await this.feeJuiceContract.methods.check_balance(0n).send().wait()
      await this.feeJuiceContract.methods.check_balance(0n).send().wait()

      this.logger.info("Claiming tokens...")
      await this.feeJuiceContract.methods
        .claim(obsidionSponsorContract.address, claimAmount, claimSecret, messageLeafIndex)
        .send()
        .wait()

      const balance = await this.feeJuiceContract.methods
        .balance_of_public(obsidionSponsorContract.address)
        .simulate()

      console.log("FeeJuiceDeployer - FPC address:", obsidionSponsorContract.address.toString())
      console.log(
        "FeeJuiceDeployer - Using obsidion account:",
        this.obsidionAccount?.getAddress().toString(),
      )
      console.log("FeeJuiceDeployer - Contract balance after funding:", balance.toString())

      this.logger.info(`Bridging complete. Contract balance: ${balance}`)
      return balance
    } catch (error) {
      this.logger.error("Error bridging fee juice:", error)
      throw error
    }
  }

  private async bridgeFeeJuiceOnL1(
    amount: bigint,
    recipient: AztecAddress,
    mint = false,
    wait = false,
    interval = 5000,
    publicClient: PublicClient<HttpTransport, Chain>,
    walletClient: WalletClient<HttpTransport, Chain, Account>,
    feeJuiceAddress: AztecAddress,
  ) {
    // Create portal manager for L1 interactions
    const portal = await L1FeeJuicePortalManager.new(
      this.pxe,
      publicClient,
      walletClient,
      this.logger,
    )

    // Bridge tokens from L1 to L2
    const { claimAmount, claimSecret, messageHash, messageLeafIndex } =
      await portal.bridgeTokensPublic(recipient, amount, mint)

    this.logger.info(
      mint
        ? `Minted ${claimAmount} fee juice on L1 and pushed to L2 portal`
        : `Bridged ${claimAmount} fee juice to L2 portal`,
    )

    this.logger.info(
      `claimAmount=${claimAmount}, claimSecret=${claimSecret}, messageHash=${messageHash}, messageLeafIndex=${messageLeafIndex}`,
    )

    this.logger.info(
      `Note: You need to wait for two L2 blocks before pulling them from the L2 side`,
    )

    if (wait) {
      this.logger.info(`Polling every ${interval / 1000}s for L1->L2 message inclusion...`)
      await this.waitForMessageInclusion(feeJuiceAddress, messageHash, claimSecret, interval)
    }

    return { claimAmount, claimSecret, messageLeafIndex }
  }

  // Use this method to get the initialized contract instance
  getFeeJuiceContract() {
    if (!this.feeJuiceContract) {
      throw new Error("FeeJuice contract not initialized")
    }
    return this.feeJuiceContract
  }
}

// Export a helper function to create an instance
export async function createFeeJuiceDeployer(pxe: PXE) {
  return new FeeJuiceDeployer(pxe)
}
