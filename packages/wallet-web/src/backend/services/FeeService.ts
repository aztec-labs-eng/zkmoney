import {
  AccountWalletWithSecretKey,
  AztecAddress,
  createLogger,
  EthAddress,
  FieldLike,
  Fr,
  L1FeeJuicePortalManager,
  PXE,
} from "@aztec/aztec.js"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { FPCContract } from "@aztec/noir-contracts.js/FPC"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { AccountManager, deriveMasterIncomingViewingSecretKey } from "@aztec/aztec.js"
import { createL1Clients } from "@aztec/ethereum"
import { PublicClient, WalletClient, Chain, Account, Transport, HttpTransport } from "viem"
import { Token, TokenService } from "./TokenService"
import { getTestAccounts } from "src/utils/testAccounts"

const MONEYMONEY = 10000000000000000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"

export class FeeService {
  private logger: ReturnType<typeof createLogger>
  private publicClient!: PublicClient<HttpTransport, Chain>
  private walletClient!: WalletClient<HttpTransport, Chain, Account>
  public tokenService: TokenService | undefined
  public fpcContract!: FPCContract
  public pxe: PXE
  public portalAddress!: EthAddress

  constructor(
    private feeJuiceAddress: AztecAddress,
    private obsidionAccount: AccountWalletWithSecretKey,
    pxe: PXE,
    portalAddress: EthAddress,
    tokenService: TokenService,
  ) {
    this.logger = createLogger(`FPC`)
    this.pxe = pxe
    this.portalAddress = portalAddress
    this.tokenService = tokenService
  }

  // Static factory method to initialize and return FeeService
  static async create(pxe: PXE, tokenService: TokenService) {
    const obsidionAccount = await FeeService.deployObsidionAccount(pxe)
    const feeJuiceAddress = await FeeService.getFeeJuiceAddress(pxe)
    const portalAddress = await FeeService.getFeeJuicePortalAddress(pxe)

    if (!tokenService) {
      throw new Error("Token service not set on FeeService!")
    }

    tokenService.setObsidionWallet(obsidionAccount)

    //convert to strings
    const feeJuiceAddressStr = feeJuiceAddress.toString()
    const portalAddressStr = portalAddress.toString()
    const obsidionAccountStr = obsidionAccount.toString()
    const obsidianAddressStr = obsidionAccount.getAddress().toString()

    //store in local storage
    localStorage.setItem("feeJuiceAddress", feeJuiceAddressStr)
    localStorage.setItem("portalAddress", portalAddressStr)
    localStorage.setItem("obsidionAccount", obsidionAccount.toString())
    localStorage.setItem("obsidianAddress", obsidianAddressStr)
    return new FeeService(feeJuiceAddress, obsidionAccount, pxe, portalAddress, tokenService)
  }

  private static async getFeeJuiceAddress(pxe: PXE) {
    const protocolAddresses = (await pxe.getNodeInfo()).protocolContractAddresses
    return protocolAddresses.feeJuice
  }

  private static async deployObsidionAccount(pxe: PXE) {
    const secretKey = Fr.random()
    const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
    const accountContract = new SingleKeyAccountContract(encryptionPrivateKey)
    const account = new AccountManager(pxe, secretKey, accountContract)
    return await account.register() // Returns AccountWalletWithSecretKey
  }

  private static async getFeeJuicePortalAddress(pxe: PXE) {
    const l1ContractAddresses = (await pxe.getNodeInfo()).l1ContractAddresses
    return l1ContractAddresses.feeJuicePortalAddress
  }

  async bridgeFeeJuice() {
    const { claimAmount, claimSecret, messageLeafIndex } = await this.bridgeFeeJuiceOnL1(
      MONEYMONEY,
      await this.obsidionAccount.getAddress(),
      true,
      true,
      5000,
    )
    await this.claimJuice(
      await this.obsidionAccount.getAddress(),
      claimAmount,
      claimSecret,
      messageLeafIndex,
    )
  }

  async bridgeFeeJuiceOnL1(
    amount: bigint,
    recipient: AztecAddress,
    mint = false,
    wait = false,
    interval = 5000,
  ) {
    const l1RpcUrl = "http://localhost:8545" //need to see what this is for the obsidion pxe
    const { publicClient, walletClient } = createL1Clients(l1RpcUrl, MNEMONIC)

    // Cast the clients to the expected types
    this.publicClient = publicClient as PublicClient
    this.walletClient = walletClient as WalletClient

    const portal = await L1FeeJuicePortalManager.new(
      this.pxe,
      this.publicClient,
      this.walletClient,
      this.logger,
    )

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

  private async claimJuice(
    recipient: AztecAddress,
    claimAmount: FieldLike,
    claimSecret: FieldLike,
    messageLeafIndex: FieldLike,
  ) {
    console.log("claimJuice")
    console.log("obsidionAccount", this.obsidionAccount.getAddress().toString())
    const obsidionFeeJuiceContract = await FeeJuiceContract.at(
      this.feeJuiceAddress,
      this.obsidionAccount,
    )

    //these are dummy transactions to ensure the L1->L2 message is included

    await obsidionFeeJuiceContract.methods.check_balance(0n).send().wait()
    await obsidionFeeJuiceContract.methods.check_balance(0n).send().wait()

    console.log("portalAddress", this.portalAddress.toString())

    // Wrap the set_portal call in try-catch
    try {
      await obsidionFeeJuiceContract.methods.set_portal(this.portalAddress).send().wait()
      console.log("set portal")
    } catch (error) {
      console.log("Portal already set or other error occurred:", error)
      // Continue execution even if this fails
    }

    //another dummy for testing
    await obsidionFeeJuiceContract.methods.check_balance(0n).send().wait()

    console.log("claim")

    await obsidionFeeJuiceContract.methods
      .claim(recipient, claimAmount, claimSecret, messageLeafIndex)
      .send()
      .wait()

    const aliceFeeJuiceBalance = await obsidionFeeJuiceContract.methods
      .balance_of_public(recipient)
      .simulate()
    console.log("Final balance:", aliceFeeJuiceBalance.toString())
  }

  private async waitForMessageInclusion(messageHash: string, claimSecret: Fr, interval: number) {
    let witness
    while (!witness) {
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

  async deployFPContractWithUSDC() {
    console.log("🚀 Starting FPC deployment with USDC...")
    if (!this.tokenService) {
      throw new Error("Token service not set on FeeService!")
    }

    const tokens: Token[] = this.tokenService.getTokens()
    const usdcToken = tokens.find(
      (token: Token) =>
        token.symbol.toUpperCase() === "USDC" || token.name.toUpperCase().includes("USD COIN"),
    )
    console.log("usdcToken: ", usdcToken)
    if (!usdcToken) {
      console.error("❌ USDC token not found in deployed tokens")
      throw new Error("USDC token not found in deployed tokens")
    }

    console.log("✅ Found USDC token at address:", usdcToken.address)

    console.log("📝 Deploying FPC contract...")
    const deployTx = await FPCContract.deploy(
      this.obsidionAccount,
      AztecAddress.fromString(usdcToken.address),
      this.obsidionAccount.getAddress(),
    ).send()

    this.fpcContract = await deployTx.deployed()
    console.log("✅ FPC Contract successfully deployed!")

    //store in local storage
    const fpcContractStr = this.fpcContract.address.toString()
    localStorage.setItem("fpcContract", fpcContractStr)

    //need to mint a bunch of tokens to the obsidion account
    //TODO
    const testAccounts = await getTestAccounts(this.pxe)
    const testAccount = testAccounts[0]

    const usdcContract = await TokenContract.at(
      AztecAddress.fromString(usdcToken.address),
      testAccount,
    )

    await usdcContract.methods
      .mint_to_private(
        testAccount.getAddress(),
        this.obsidionAccount.getAddress(),
        100000000000000000000000000000000,
      )
      .send()
      .wait()

    await usdcContract.methods
      .mint_to_public(testAccount.getAddress(), 100000000000000000000000000000000)
      .send()
      .wait()

    return {
      fpcContract: this.fpcContract,
      usdcAddress: usdcToken.address,
    }
  }

  async getFPCContract() {
    return this.fpcContract
  }
}
