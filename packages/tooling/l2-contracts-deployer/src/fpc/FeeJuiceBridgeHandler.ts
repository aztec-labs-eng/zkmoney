import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { L1FeeJuicePortalManager } from "@aztec-labs/aztec.js/ethereum"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { createLogger, type Logger } from "@aztec-labs/foundation/log"
import { FeeJuiceContract } from "@aztec-labs/aztec.js/protocol"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { createEthereumChain } from "@aztec-labs/ethereum/chain"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { waitForL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { retryUntil } from "@aztec-labs/foundation/retry"
import type { Account } from "@aztec-labs/aztec.js/account"
import { FeeJuicePaymentMethodWithClaim, type FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import type { SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import { waitForSandboxL1ToL2Message } from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"

export interface BridgeResult {
  claimAmount: bigint
  claimSecret: Fr
  messageHash: string
  messageLeafIndex: bigint
}

export interface FeePaymentWithClaimOptions {
  sender: AztecAddress
  bridgeResult: BridgeResult
  gasSettings?: GasSettings
}

export class FeeJuiceBridgeHandler {
  private portalManager?: L1FeeJuicePortalManager
  private feeJuiceContract?: FeeJuiceContract
  private logger: Logger

  constructor(
    private wallet: ObsidionWalletBackend,
    private l1Client: ExtendedViemWalletClient,
    _l1RpcUrl: string,
    _chainId: number,
  ) {
    this.logger = createLogger("FeeJuiceBridgeHandler")
  }

  public static createL1ClientFromMnemonic(
    mnemonic: string,
    addressIndex: number,
    l1RpcUrl: string,
    chainId: number,
  ): ExtendedViemWalletClient {
    const hdAccount = mnemonicToAccount(mnemonic, { addressIndex })
    return createExtendedL1Client(
      [l1RpcUrl],
      hdAccount,
      createEthereumChain([l1RpcUrl], chainId).chainInfo,
    )
  }

  public static createL1ClientFromPrivateKey(
    privateKey: `0x${string}`,
    l1RpcUrl: string,
    chainId: number,
  ): ExtendedViemWalletClient {
    const account = privateKeyToAccount(privateKey)
    return createExtendedL1Client(
      [l1RpcUrl],
      account,
      createEthereumChain([l1RpcUrl], chainId).chainInfo,
    )
  }

  private async initialize(): Promise<void> {
    if (!this.portalManager) {
      const {
        l1ContractAddresses: { feeJuiceAddress, feeJuicePortalAddress, feeAssetHandlerAddress },
      } = await this.wallet.node.getNodeInfo()
      if (feeJuiceAddress.isZero() || feeJuicePortalAddress.isZero()) {
        throw new Error("Portal or token not deployed on L1")
      }
      const configuredHandler = process.env.FEE_ASSET_HANDLER
      const handlerAddress =
        feeAssetHandlerAddress && !feeAssetHandlerAddress.isZero()
          ? feeAssetHandlerAddress
          : configuredHandler
          ? EthAddress.fromString(configuredHandler)
          : undefined
      this.portalManager = new L1FeeJuicePortalManager(
        feeJuicePortalAddress,
        feeJuiceAddress,
        handlerAddress,
        this.l1Client,
        this.logger,
      )
    }

    this.feeJuiceContract ??= FeeJuiceContract.withWallet(this.wallet)
  }

  async getL1Balance(): Promise<bigint> {
    await this.initialize()
    return await this.portalManager!.getTokenManager().getL1TokenBalance(
      this.l1Client.account.address,
    )
  }

  async getMintableAmount(): Promise<bigint> {
    await this.initialize()
    return await this.portalManager!.getTokenManager().getMintAmount()
  }

  async mintOnL1(): Promise<void> {
    await this.initialize()
    this.logger.info(`Minting fee juice on L1 for ${this.l1Client.account.address}`)
    await this.portalManager!.getTokenManager().mint(this.l1Client.account.address)
    const balance = await this.getL1Balance()
    this.logger.info(`L1 balance after mint: ${balance}`)
  }

  async getL2Balance(address: AztecAddress, from?: AztecAddress): Promise<bigint> {
    await this.initialize()
    const { result } = await this.feeJuiceContract!.methods.balance_of_public(address).simulate({
      from: from || address,
    })
    return BigInt(result.toString())
  }

  async bridge(
    amount: bigint,
    recipient: AztecAddress,
    mint?: boolean,
    timeoutSeconds: number = 120,
    account?: Account,
  ): Promise<BridgeResult> {
    await this.initialize()

    this.logger.info(`Bridging ${amount} fee juice to ${recipient.toString()}`)

    let l1Balance = await this.getL1Balance()
    if (mint) {
      this.logger.info(`Current L1 balance: ${l1Balance}`)

      if (l1Balance < amount) {
        this.logger.info(`Insufficient L1 balance, minting fee juice...`)
        await this.mintOnL1()
        l1Balance = await this.getL1Balance()
      }
    }

    const shouldMint = false
    this.logger.info(
      `bridgeTokensPublic: recipient=${recipient.toString()}, amount=${amount}, mint=${shouldMint}`,
    )

    this.logger.info(`L1 fee juice balance: ${l1Balance}`)
    if (!shouldMint && l1Balance < amount) {
      this.logger.warn(
        `WARNING: L1 balance (${l1Balance}) < bridge amount (${amount}). Bridge will likely fail.`,
      )
    }

    const result = await this.portalManager!.bridgeTokensPublic(recipient, amount, shouldMint)

    this.logger.info(`Bridged tokens, waiting for L1->L2 message...`)

    const messageHash = Fr.fromHexString(result.messageHash)
    if (account) {
      await waitForSandboxL1ToL2Message(this.wallet.node, messageHash, { timeoutSeconds })
    } else {
      await waitForL1ToL2MessageReady(this.wallet.node, messageHash, { timeoutSeconds })
    }

    this.logger.info(`Waiting for message ${result.messageHash} to be synced by archiver...`)
    const isSynced = async () =>
      (await this.wallet.node.getL1ToL2MessageIndex(Fr.fromHexString(result.messageHash))) !==
      undefined
    await retryUntil(isSynced, `L1 to L2 message ${result.messageHash} sync`, timeoutSeconds, 1)
    this.logger.info(`Message ${result.messageHash} synced by archiver`)

    if (!account) {
      const blockAtSync = await this.wallet.node.getBlockNumber()
      const targetBlock = blockAtSync + 2
      this.logger.info(`Waiting for L2 block ${targetBlock} (current: ${blockAtSync})...`)
      await retryUntil(
        async () => (await this.wallet.node.getBlockNumber()) >= targetBlock,
        `L2 block ${targetBlock}`,
        timeoutSeconds,
        2,
      )
      this.logger.info(`Reached block ${await this.wallet.node.getBlockNumber()}`)
    }

    return {
      claimAmount: result.claimAmount,
      claimSecret: result.claimSecret,
      messageHash: result.messageHash,
      messageLeafIndex: result.messageLeafIndex,
    }
  }

  async claim(
    bridgeResult: BridgeResult,
    recipient: AztecAddress,
    claimAddress: AztecAddress,
    noVerifyBalance: boolean = false,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<void> {
    await this.initialize()

    this.logger.info(`Claiming ${bridgeResult.claimAmount} fee juice for ${recipient.toString()}`)

    const sendOptions: SendInteractionOptions = { from: claimAddress }

    if (feePaymentMethod) {
      const gasSettings = GasSettings.fallback({
        maxFeesPerGas: await this.wallet.node.getCurrentMinFees(),
        gasLimits: Gas.from((await this.wallet.node.getNodeInfo()).txsLimits.gas),
      })
      sendOptions.fee = { paymentMethod: feePaymentMethod, gasSettings }
    }

    const { receipt } = await this.feeJuiceContract!.methods.claim(
      recipient,
      bridgeResult.claimAmount,
      bridgeResult.claimSecret,
      bridgeResult.messageLeafIndex,
    ).send(sendOptions)

    this.logger.info(`Claimed fee juice: ${receipt.txHash.toString()}`)

    if (!noVerifyBalance) {
      const balance = await this.getL2Balance(recipient, claimAddress)
      this.logger.info(`New balance: ${balance}`)
    }
  }

  async bridgeAndClaim(
    amount: bigint,
    recipient: AztecAddress,
    claimAccount: AztecAddress,
    mint?: boolean,
    timeoutSeconds?: number,
    account?: Account,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<bigint> {
    const bridgeResult = await this.bridge(amount, recipient, mint, timeoutSeconds, account)
    await this.claim(bridgeResult, recipient, claimAccount, false, feePaymentMethod)

    return await this.getL2Balance(recipient, claimAccount)
  }

  async createFeePaymentMethodWithClaim(
    options: FeePaymentWithClaimOptions,
  ): Promise<SendInteractionOptions> {
    const { sender, bridgeResult, gasSettings } = options

    const gas =
      gasSettings ||
      GasSettings.fallback({
        maxFeesPerGas: (await this.wallet.node.getCurrentMinFees()).mul(1.5),
        gasLimits: Gas.from((await this.wallet.node.getNodeInfo()).txsLimits.gas),
      })

    return {
      from: sender,
      fee: {
        paymentMethod: new FeeJuicePaymentMethodWithClaim(sender, {
          claimAmount: bridgeResult.claimAmount,
          claimSecret: bridgeResult.claimSecret,
          messageLeafIndex: bridgeResult.messageLeafIndex,
        }),
        gasSettings: gas,
      },
    }
  }

  async getFeeJuiceContractL2(): Promise<FeeJuiceContract> {
    await this.initialize()
    return FeeJuiceContract.withWallet(this.wallet)
  }
}
