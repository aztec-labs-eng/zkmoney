//When testing locally, this will auto deploy.
//when testing on testnet/ our hosted pxe, this will be already deployed.
//all deployed on one pxe instance for now.

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createLogger, Logger } from "@aztec/foundation/log"
import { Fq, Fr } from "@aztec/aztec.js/fields"
import { FeeJuicePaymentMethodWithClaim, SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { AccountManager, BaseWallet } from "@aztec/aztec.js/wallet"
import { mnemonicToAccount } from "viem/accounts"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import {
  createExtendedL1Client,
  createEthereumChain,
  ExtendedViemWalletClient,
} from "@aztec/ethereum"
import { ObsidionDeployerFPCContractClass } from "../services/ObsidionDeployerFPCContractClass.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { FEE_MULTIPLIER, L1_CHAIN_ID, TESTNET_TIMEOUT } from "../utils/index.js"
import {
  getSponsoredFeePaymentMethod,
  getSponsoredFPCAddress,
  getSponsoredFPCInstance,
} from "./sponsored_fpc.js"
import { sendEmptyTxs } from "../utils/helper.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { PXE } from "@aztec/pxe/client/lazy"

const MONEYMONEY = 1000000000000000000000n
const MONEYMONEY_SANDBOX = 1000000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"
const logger = createLogger("FeeJuice")

export const OBSIDION_DEPLOYER_SECRET_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000000"

//When testing locally, this will auto deploy.
//when testing on testnet/ our hosted pxe, this will be already deployed.
//all deployed on one pxe instance for now.

export class FpcDeployer {
  private wallet: ObsidionWallet
  private logger: Logger
  private accountManager: AccountManager | undefined
  private obsidionDeployerFPC: AccountWithSecretKey | null = null
  private feeJuiceContract: FeeJuiceContract | null = null
  private l1RpcUrl: string
  private chainId: number
  private isTestnet: boolean
  private l1Clients: ExtendedViemWalletClient | undefined
  private deployer: BaseAccount | undefined
  private feeJuiceAmount: bigint

  constructor(
    wallet: ObsidionWallet,
    l1RpcUrl: string,
    isTestnet: boolean,
    options: {
      l1Clients?: ExtendedViemWalletClient
      deployer?: BaseAccount
    },
  ) {
    this.wallet = wallet
    this.logger = createLogger("FeeJuice")
    this.l1RpcUrl = l1RpcUrl
    this.chainId = isTestnet ? L1_CHAIN_ID.SEPOLIA : L1_CHAIN_ID.LOCAL
    this.isTestnet = isTestnet
    this.l1Clients = options.l1Clients
    this.deployer = options.deployer
    this.feeJuiceAmount = isTestnet ? MONEYMONEY : MONEYMONEY_SANDBOX

    console.log(
      "constructor: ",
      this.l1RpcUrl,
      this.chainId,
      this.isTestnet,
      // this.deployer?.address.toString(),
    )
  }

  async setup() {
    console.log("setup...")
    // Create obsidion account
    const { account, signingKey } = await this.createObsidionDeployerFPC()
    this.obsidionDeployerFPC = account

    console.log("funding obsidion account...")
    const { feeJuiceAddress, feeJuicePortalAddress, obsidionFeeJuiceContract } =
      await this.fundObsdionAccount()

    this.feeJuiceContract = obsidionFeeJuiceContract

    return {
      obsidionDeployerFPC: this.obsidionDeployerFPC,
      obsidionDeployerFPCSigningKey: signingKey,
      feeJuiceAddress,
      feeJuicePortalAddress,
      feeJuiceContract: this.feeJuiceContract,
    }
  }

  public async createObsidionDeployerFPC() {
    console.log("creating obsidion deployer fpc account...")
    const secretKey = Fr.fromHexString(OBSIDION_DEPLOYER_SECRET_KEY)
    const signinigKey = Fq.random()

    const accountContract = await ObsidionDeployerFPCContractClass.create(
      signinigKey,
      this.wallet.node,
    )

    this.accountManager = await AccountManager.create(this.wallet, secretKey, accountContract)

    this.logger.info("Obsidion deployer fpc account created:", {
      address: this.accountManager.address.toString(),
    })

    // register the contract. not sure if this is needed given deploy() below might do the same.
    await this.wallet.registerContract(
      this.accountManager.getInstance(),
      await accountContract.getContractArtifact(),
      secretKey,
    )
    console.log("registered")

    // Register the account in the wallet BEFORE deploying
    await this.wallet.setAccounts([await this.accountManager.getAccount()])
    console.log("account added to wallet")

    if (!this.isTestnet || this.deployer) {
      this.logger.info("sandbox: deploying obsidion deployer fpc...")
      console.log("deploying obsidion deployer fpc...")
      // deploy the contract
      const deployMethod = await this.accountManager.getDeployMethod()
      console.log("deployMethod: ", deployMethod)
      await deployMethod
        .send({
          fee: {
            paymentMethod: this.deployer
              ? undefined
              : await getSponsoredFeePaymentMethod(this.wallet.pxe),
            gasSettings: GasSettings.default({
              maxFeesPerGas: (await this.wallet.node.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
            }),
          },
          skipClassPublication: false,
          skipInstancePublication: false,
          skipInitialization: false,
          from: this.deployer ? this.deployer.getAddress() : this.accountManager.address,
        })
        .wait({ timeout: this.isTestnet ? TESTNET_TIMEOUT : undefined })
    }

    try {
      const testAccount = await this.wallet.getAccountFromAddress(this.accountManager.address)
      console.log("✓ Account successfully registered:", testAccount.getAddress().toString())
    } catch (e) {
      console.error("✗ Account registration failed:", e)
    }

    return {
      account: await this.accountManager.getAccount(),
      signingKey: signinigKey.toString(),
    }
  }

  async getFeeJuiceBalance(address: AztecAddress) {
    if (!this.feeJuiceContract) {
      throw new Error("FeeJuice contract not initialized")
    }
    const balance = await this.feeJuiceContract.methods.balance_of_public(address).simulate({
      from: address,
    })

    //TODO: test, version using simualte public
    //this is an initializer function and not user facing
    //not using a obsidionaccount so dont think i can simualte public here

    // const args = [address.toField()]
    // const functionSignature = "balance_of_public((Field))"
    // const balanceFr = await simulatePublicCall()

    return balance
  }

  // private async waitForMessageInclusion(
  //   feeJuiceAddress: AztecAddress,
  //   messageHash: string,
  //   claimSecret: Fr,
  //   interval = 5000,
  // ) {
  //   if (this.obsidionDeployerFPC && !this.isTestnet) {
  //     await sendEmptyTxs(this.wallet, this.obsidionDeployerFPC, 2)
  //   }

  //   let witness
  //   while (!witness) {
  //     await new Promise((resolve) => setTimeout(resolve, interval))
  //     try {
  //       witness = await this.wallet.node.getL1ToL2MessageMembershipWitness(
  //         feeJuiceAddress,
  //         Fr.fromHexString(messageHash),
  //         claimSecret,
  //       )
  //     } catch (err) {
  //       this.logger.info(`Error getting witness: ${err}`)
  //     }
  //     if (!witness) {
  //       this.logger.info(`No L1->L2 message found, checking again in ${interval / 1000}s...`)
  //     }
  //   }
  //   this.logger.info("Message included on L2")
  // }

  // private async waitForStateRootChange() {
  //   if (this.isTestnet) {
  //     // if devnet, wait 2 block, i.e. 80 seconds
  //     // if devnet, wait until block number increases by 2
  //     const initialBlock = await this.pxe.getBlockNumber()
  //     this.logger.info(`Initial block: ${initialBlock}`)
  //     const targetBlock = initialBlock + 2
  //     let currentBlock = initialBlock

  //     while (currentBlock < targetBlock) {
  //       await new Promise((resolve) => setTimeout(resolve, 10000))
  //       currentBlock = await this.pxe.getBlockNumber()
  //       this.logger.info(`Waiting for blocks: current=${currentBlock}, target=${targetBlock}`)
  //     }
  //   }
  // }

  private async fundObsdionAccount() {
    console.log("fundObsdionAccount...")
    if (!this.obsidionDeployerFPC) {
      throw new Error("Obsidion account not initialized")
    }

    // Get contract addresses
    console.log("Getting contract addresses...")
    const { protocolContractAddresses, l1ContractAddresses } = await this.wallet.node.getNodeInfo()

    const feeJuiceAddress = protocolContractAddresses.feeJuice
    const feeJuicePortalAddress = l1ContractAddresses.feeJuicePortalAddress
    console.log("Contract addresses retrieved:", {
      feeJuiceAddress: feeJuiceAddress.toString(),
      feeJuicePortalAddress: feeJuicePortalAddress.toString(),
    })

    // Setup L1 client
    console.log("Setting up L1 clients...")
    const l1Clients = await this.setupL1Clients()
    console.log("L1 clients setup complete")

    const portalManager = await L1FeeJuicePortalManager.new(
      this.wallet.node,
      l1Clients,
      this.logger,
    )

    const fpcAddress = this.obsidionDeployerFPC.getAddress()
    console.log("FPC Address:", fpcAddress.toString())

    const l1FeeJuiceBalance = await portalManager
      .getTokenManager()
      .getL1TokenBalance(l1Clients.account.address)
    console.log("L1 Fee Juice Balance:", l1FeeJuiceBalance)

    const mint = l1FeeJuiceBalance < this.feeJuiceAmount
    console.log("Mint?:", mint, l1FeeJuiceBalance, this.feeJuiceAmount)

    // Bridge tokens from L1 to L2
    console.log("Starting bridgeTokensPublic call...")
    const { claimAmount, claimSecret, messageHash, messageLeafIndex } =
      await portalManager.bridgeTokensPublic(fpcAddress, this.feeJuiceAmount, mint)
    console.log("bridgeTokensPublic completed")

    // this.logger.info("Waiting for L1->L2 message inclusion...")
    // console.log("Waiting for L1->L2 message inclusion...")
    // await this.waitForMessageInclusion(feeJuiceAddress, messageHash, claimSecret)
    // this.logger.info("Message inclusion confirmed")
    // console.log("Message inclusion confirmed")

    // this.logger.info("waiting for state root change...")
    // console.log("waiting for state root change...")
    // await this.waitForStateRootChange()
    // console.log("state root change completed")

    if (this.obsidionDeployerFPC && !this.isTestnet) {
      await sendEmptyTxs(this.wallet, this.obsidionDeployerFPC, 2)
    }

    this.logger.info("Waiting for L1->L2 message inclusion...")

    await waitForL1ToL2MessageReady(this.wallet.node, Fr.fromHexString(messageHash), {
      timeoutSeconds: 120, // is this appropriate?
      forPublicConsumption: false,
    })

    this.logger.info("deploying account along with claim...")

    this.feeJuiceContract = await FeeJuiceContract.at(feeJuiceAddress, this.wallet)

    let tx
    if (this.isTestnet && !this.deployer) {
      console.log("deploying account along with claim... testnet")
      if (!this.accountManager) {
        throw new Error("Account manager not initialized")
      }
      const deployMethod = await this.accountManager.getDeployMethod()

      tx = await deployMethod
        .send({
          from: this.obsidionDeployerFPC.getAddress(),
          fee: {
            paymentMethod: new FeeJuicePaymentMethodWithClaim(
              this.obsidionDeployerFPC.getAddress(),
              {
                claimAmount,
                claimSecret,
                messageLeafIndex,
              },
            ),
            gasSettings: GasSettings.default({
              maxFeesPerGas: (await this.wallet.node.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
            }),
          },
          skipClassPublication: false,
          skipInstancePublication: false,
        })
        .wait({
          timeout: this.isTestnet ? TESTNET_TIMEOUT : undefined,
        })
    } else if (!this.deployer) {
      console.log("claiming...")
      console.log("obsidionDeployerFPC address: ", this.obsidionDeployerFPC.getAddress().toString())
      console.log("claimAmount: ", claimAmount.toString())
      console.log("claimSecret: ", claimSecret.toString())
      console.log("messageLeafIndex: ", messageLeafIndex.toString())
      tx = await this.feeJuiceContract.methods
        .claim(this.obsidionDeployerFPC.getAddress(), claimAmount, claimSecret, messageLeafIndex)
        .send({
          from: this.obsidionDeployerFPC.getAddress(),
          fee: {
            paymentMethod: this.deployer
              ? undefined
              : await getSponsoredFeePaymentMethod(this.wallet.pxe),
            gasSettings: GasSettings.default({
              maxFeesPerGas: (await this.wallet.node.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
            }),
          },
        })
        .wait({
          timeout: this.isTestnet ? TESTNET_TIMEOUT : undefined,
        })
    } else {
      throw new Error("Deployer not found")
    }

    this.logger.info("tx: ", [tx.status, tx.txHash.toString()])

    const balance = await this.feeJuiceContract.methods
      .balance_of_public(this.obsidionDeployerFPC.getAddress())
      .simulate({
        from: this.obsidionDeployerFPC.getAddress(),
      })

    this.logger.info(`Obsidion Deployer FPC funded with ${balance.toString()} fee juice`)

    return {
      feeJuiceAddress,
      feeJuicePortalAddress,
      obsidionFeeJuiceContract: this.feeJuiceContract, // Return the stored instance
    }
  }

  private async setupL1Clients(): Promise<ExtendedViemWalletClient> {
    if (this.l1Clients) {
      return this.l1Clients
    }

    const hdAccount1 = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
    const hdAccount2 = mnemonicToAccount(MNEMONIC, { addressIndex: 1 })

    const l1Clients1 = createExtendedL1Client(
      [this.l1RpcUrl],
      hdAccount1,
      createEthereumChain([this.l1RpcUrl], this.chainId).chainInfo,
    )

    // if sandbox, just return client with index 0 acc
    if (this.chainId === L1_CHAIN_ID.LOCAL) return l1Clients1

    // if devnet, return client with index 1 acc funded by index 0 acc
    const l1Clients2 = createExtendedL1Client(
      [this.l1RpcUrl],
      hdAccount2,
      createEthereumChain([this.l1RpcUrl], this.chainId).chainInfo,
    )

    const balanceInWei = await l1Clients2.getBalance({
      address: l1Clients2.account.address,
    })

    const balanceInEth = Number(balanceInWei) / 1e18
    console.log("balanceInEth: ", balanceInEth)

    if (balanceInEth < 1) {
      const txHash = await l1Clients1.sendTransaction({
        to: l1Clients2.account.address,
        value: BigInt(1e18),
      })
      console.log("txHash: ", txHash)
      // wait 10 seconds
      await new Promise((resolve) => setTimeout(resolve, 5000))

      const balanceInWei = await l1Clients2.getBalance({
        address: l1Clients2.account.address,
      })

      const balanceInEth = Number(balanceInWei) / 1e18
      console.log("ETG balance after faucet: ", balanceInEth)
    }
    console.log("address: ", l1Clients2.account.address.toString())

    return l1Clients2 as ExtendedViemWalletClient
  }
}

export async function createFpcDeployer(
  wallet: ObsidionWallet,
  l1RpcUrl: string,
  isTestnet: boolean,
  options: {
    l1Clients?: ExtendedViemWalletClient
    deployer?: BaseAccount
  },
) {
  if (!isTestnet) {
    try {
      const sponsoredFPCAddress = await getSponsoredFPCAddress()
      console.log("sponsoredFPCAddress: ", sponsoredFPCAddress.toString())
      console.log("wallet node: ", wallet.node)

      const feePaymentMethod = await getSponsoredFeePaymentMethod2(wallet.pxe)
      console.log("feePaymentMethod: ", feePaymentMethod)

      // const contracts = await wallet.node.getL1ContractAddresses()
      // console.log("contracts: l1111111 ", contracts)

      // const sponsoredFPCContract = await wallet.node.getContract(sponsoredFPCAddress)
      // console.log("sponsoredFPCContract", sponsoredFPCContract)

      // if (!sponsoredFPCContract) {
      //   console.log("Sponsored FPC contract not found, skipping...")
      //   return
      // }

      // await wallet.pxe.registerContract({
      //   instance: sponsoredFPCContract,
      //   artifact: (
      //     await import("@aztec/noir-contracts.js/SponsoredFPC")
      //   ).SponsoredFPCContractArtifact,
      // })
    } catch (error) {
      console.error("Error registering sponsored FPC contract:", error)
      return undefined
    }
  }

  return new FpcDeployer(wallet, l1RpcUrl, isTestnet, options)
}

export const getSponsoredFeePaymentMethod2 = async (pxe: PXE) => {
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  console.log("registering sponsored fpc contract...")
  await pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })

  return sponsoredFPCInstance
}

export const getExistingObsidionDeployerFPC = async (
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  signingKeyStr: string,
) => {
  const secretKey = Fr.fromHexString(OBSIDION_DEPLOYER_SECRET_KEY)
  const signingKey = Fq.fromString(signingKeyStr)

  const accountContract = await ObsidionDeployerFPCContractClass.create(signingKey, wallet.node)

  const accountManager = await AccountManager.create(wallet, secretKey, accountContract)

  // Register the contract
  await wallet.registerContract(
    accountManager.getInstance(),
    await accountContract.getContractArtifact(),
    secretKey,
  )

  const account = await accountManager.getAccount()

  // Add to wallet's internal account map
  await wallet.setAccounts([account])

  return account
}
