import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { EthAddress } from "@aztec/aztec.js/addresses"
import type {
  L1TokenManager,
  L2AmountClaim,
  L2AmountClaimWithRecipient,
} from "@aztec/aztec.js/ethereum"
import { L1TokenPortalManager } from "@aztec/aztec.js/ethereum"
import { Fr } from "@aztec/aztec.js/fields"
import type { Logger } from "@aztec/aztec.js/log"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { SiblingPath } from "@aztec/aztec.js/trees"
import type { TxReceipt } from "@aztec/aztec.js/tx"
import type { Wallet } from "@aztec/aztec.js/wallet"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import type { L1ContractAddresses } from "@aztec/ethereum/l1-contract-addresses"
import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { EpochNumber } from "@aztec/foundation/branded-types"
import { retryUntil } from "@aztec/foundation/retry"
import { TestERC20Abi, TokenPortalAbi, TokenPortalBytecode } from "@aztec/l1-artifacts"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { TokenBridgeContract } from "@aztec/noir-contracts.js/TokenBridge"

import { type Hex, getContract } from "viem"
import { expect } from "vitest"

/**
 * Deploy L1 token and portal, initialize portal, deploy L2 token + bridge, attach to portal.
 */
export async function deployAndInitializeTokenAndBridgeContracts(
  wallet: Wallet,
  l1Client: ExtendedViemWalletClient,
  rollupRegistryAddress: EthAddress,
  owner: AztecAddress,
  underlyingERC20Address: EthAddress,
): Promise<{
  token: TokenContract
  bridge: TokenBridgeContract
  tokenPortalAddress: EthAddress
  tokenPortal: any
  underlyingERC20: any
}> {
  const { address: tokenPortalAddress } = await deployL1Contract(
    l1Client,
    TokenPortalAbi,
    TokenPortalBytecode,
  )
  const tokenPortal = getContract({
    address: tokenPortalAddress.toString(),
    abi: TokenPortalAbi,
    client: l1Client,
  })

  const token = await TokenContract.deploy(wallet, owner, "TokenName", "TokenSymbol", 18).send({
    from: owner,
  })

  const bridge = await TokenBridgeContract.deploy(wallet, token.address, tokenPortalAddress).send({
    from: owner,
  })

  await token.methods.set_minter(bridge.address, true).send({ from: owner })

  await tokenPortal.write.initialize(
    [
      rollupRegistryAddress.toString(),
      underlyingERC20Address!.toString(),
      bridge.address.toString(),
    ],
    {} as any,
  )

  const underlyingERC20 = getContract({
    address: underlyingERC20Address.toString(),
    abi: TestERC20Abi,
    client: l1Client,
  })

  return { token, bridge, tokenPortalAddress, tokenPortal, underlyingERC20 }
}

export type CrossChainContext = {
  l2Token: AztecAddress
  l2Bridge: AztecAddress
  tokenPortal: EthAddress
  underlying: EthAddress
  ethAccount: EthAddress
  ownerAddress: AztecAddress
  inbox: EthAddress
  outbox: EthAddress
}

/**
 * Harness for testing cross-chain interactions: L1 deposit -> L2 claim,
 * L2 withdrawal -> L1 finalization.
 */
export class CrossChainTestHarness {
  static async new(
    aztecNode: AztecNode,
    l1Client: ExtendedViemWalletClient,
    wallet: Wallet,
    ownerAddress: AztecAddress,
    logger: Logger,
    underlyingERC20Address: EthAddress,
  ): Promise<CrossChainTestHarness> {
    const ethAccount = EthAddress.fromString((await l1Client.getAddresses())[0]!)
    const l1ContractAddresses = (await aztecNode.getNodeInfo()).l1ContractAddresses

    logger.info("Deploying and initializing token, portal and its bridge...")
    const { token, bridge, tokenPortalAddress, underlyingERC20 } =
      await deployAndInitializeTokenAndBridgeContracts(
        wallet,
        l1Client,
        l1ContractAddresses.registryAddress,
        ownerAddress,
        underlyingERC20Address,
      )
    logger.info("Deployed and initialized token, portal and its bridge.")

    return new CrossChainTestHarness(
      aztecNode,
      logger,
      token,
      bridge,
      ethAccount,
      tokenPortalAddress,
      underlyingERC20.address,
      l1Client,
      l1ContractAddresses,
      wallet,
      ownerAddress,
    )
  }

  private readonly l1TokenManager: L1TokenManager
  private readonly l1TokenPortalManager: L1TokenPortalManager

  constructor(
    public aztecNode: AztecNode,
    public logger: Logger,
    public l2Token: TokenContract,
    public l2Bridge: TokenBridgeContract,
    public ethAccount: EthAddress,
    public tokenPortalAddress: EthAddress,
    public underlyingERC20Address: EthAddress,
    public l1Client: ExtendedViemWalletClient,
    public readonly l1ContractAddresses: L1ContractAddresses,
    public readonly wallet: Wallet,
    public readonly ownerAddress: AztecAddress,
  ) {
    this.l1TokenPortalManager = new L1TokenPortalManager(
      this.tokenPortalAddress,
      this.underlyingERC20Address,
      this.l1ContractAddresses.feeAssetHandlerAddress,
      this.l1ContractAddresses.outboxAddress,
      this.l1Client,
      this.logger,
    )
    this.l1TokenManager = this.l1TokenPortalManager.getTokenManager()
  }

  async mintTokensOnL1(amount: bigint) {
    const contract = getContract({
      abi: TestERC20Abi,
      address: this.l1TokenManager.tokenAddress.toString(),
      client: this.l1Client,
    })
    const balanceBefore = await this.l1TokenManager.getL1TokenBalance(this.ethAccount.toString())
    const hash = await contract.write.mint([this.ethAccount.toString(), amount])
    await this.l1Client.waitForTransactionReceipt({ hash })
    expect(await this.l1TokenManager.getL1TokenBalance(this.ethAccount.toString())).toEqual(
      balanceBefore + amount,
    )
  }

  getL1BalanceOf(address: EthAddress) {
    return this.l1TokenManager.getL1TokenBalance(address.toString())
  }

  sendTokensToPortalPublic(bridgeAmount: bigint, mint = false) {
    return this.l1TokenPortalManager.bridgeTokensPublic(this.ownerAddress, bridgeAmount, mint)
  }

  sendTokensToPortalPrivate(bridgeAmount: bigint, mint = false) {
    return this.l1TokenPortalManager.bridgeTokensPrivate(this.ownerAddress, bridgeAmount, mint)
  }

  async mintTokensPublicOnL2(amount: bigint) {
    this.logger.info("Minting tokens on L2 publicly")
    await this.l2Token.methods
      .mint_to_public(this.ownerAddress, amount)
      .send({ from: this.ownerAddress })
  }

  async mintTokensPrivateOnL2(amount: bigint) {
    await this.l2Token.methods
      .mint_to_private(this.ownerAddress, amount)
      .send({ from: this.ownerAddress })
  }

  async consumeMessageOnAztecAndMintPrivately(
    claim: Pick<
      L2AmountClaimWithRecipient,
      "claimAmount" | "claimSecret" | "messageLeafIndex" | "recipient"
    >,
  ) {
    this.logger.info("Consuming messages on L2 privately")
    const {
      recipient,
      claimAmount,
      claimSecret: secretForL2MessageConsumption,
      messageLeafIndex,
    } = claim
    await this.l2Bridge.methods
      .claim_private(recipient, claimAmount, secretForL2MessageConsumption, messageLeafIndex)
      .send({ from: this.ownerAddress })
  }

  async consumeMessageOnAztecAndMintPublicly(
    claim: Pick<L2AmountClaim, "claimAmount" | "claimSecret" | "messageLeafIndex">,
  ) {
    this.logger.info("Consuming messages on L2 publicly")
    const { claimAmount, claimSecret, messageLeafIndex } = claim
    await this.l2Bridge.methods
      .claim_public(this.ownerAddress, claimAmount, claimSecret, messageLeafIndex)
      .send({ from: this.ownerAddress })
  }

  async withdrawPrivateFromAztecToL1(
    withdrawAmount: bigint,
    authwitNonce: Fr = Fr.ZERO,
    authWitness: AuthWitness,
  ): Promise<TxReceipt> {
    return await this.l2Bridge.methods
      .exit_to_l1_private(
        this.l2Token.address,
        this.ethAccount,
        withdrawAmount,
        EthAddress.ZERO,
        authwitNonce,
      )
      .send({ authWitnesses: [authWitness], from: this.ownerAddress })
  }

  async withdrawPublicFromAztecToL1(
    withdrawAmount: bigint,
    authwitNonce: Fr = Fr.ZERO,
  ): Promise<TxReceipt> {
    return await this.l2Bridge.methods
      .exit_to_l1_public(this.ethAccount, withdrawAmount, EthAddress.ZERO, authwitNonce)
      .send({ from: this.ownerAddress })
  }

  async getL2PrivateBalanceOf(owner: AztecAddress) {
    return await this.l2Token.methods.balance_of_private(owner).simulate({ from: owner })
  }

  async expectPrivateBalanceOnL2(owner: AztecAddress, expectedBalance: bigint) {
    const balance = await this.getL2PrivateBalanceOf(owner)
    this.logger.info(`Account ${owner} balance: ${balance}`)
    expect(balance).toBe(expectedBalance)
  }

  async getL2PublicBalanceOf(owner: AztecAddress) {
    return await this.l2Token.methods
      .balance_of_public(owner)
      .simulate({ from: this.ownerAddress })
  }

  async expectPublicBalanceOnL2(owner: AztecAddress, expectedBalance: bigint) {
    const balance = await this.getL2PublicBalanceOf(owner)
    expect(balance).toBe(expectedBalance)
  }

  async getL2ToL1MessageLeaf(
    withdrawAmount: bigint,
    callerOnL1: EthAddress = EthAddress.ZERO,
  ): Promise<Fr> {
    return await this.l1TokenPortalManager.getL2ToL1MessageLeaf(
      withdrawAmount,
      this.ethAccount,
      this.l2Bridge.address,
      callerOnL1,
    )
  }

  withdrawFundsFromBridgeOnL1(
    amount: bigint,
    epochNumber: EpochNumber,
    messageIndex: bigint,
    siblingPath: SiblingPath<number>,
  ) {
    return this.l1TokenPortalManager.withdrawFunds(
      amount,
      this.ethAccount,
      epochNumber,
      messageIndex,
      siblingPath,
    )
  }

  async transferToPrivateOnL2(shieldAmount: bigint) {
    this.logger.info("Transferring to private on L2")
    await this.l2Token.methods
      .transfer_to_private(this.ownerAddress, shieldAmount)
      .send({ from: this.ownerAddress })
  }

  async transferToPublicOnL2(amount: bigint, authwitNonce = Fr.ZERO) {
    this.logger.info("Transferring tokens to public")
    await this.l2Token.methods
      .transfer_to_public(this.ownerAddress, this.ownerAddress, amount, authwitNonce)
      .send({ from: this.ownerAddress })
  }

  /**
   * Progress the rollup so the L1->L2 message becomes consumable.
   * We need 2 blocks of progress due to the 1-block lag in the message tree.
   */
  async makeMessageConsumable(msgHash: Fr | Hex) {
    const frMsgHash = typeof msgHash === "string" ? Fr.fromHexString(msgHash) : msgHash
    await retryUntil(
      async () => await this.aztecNode.isL1ToL2MessageSynced(frMsgHash),
      "message sync",
      10,
    )

    await this.mintTokensPublicOnL2(0n)
    await this.mintTokensPublicOnL2(0n)
  }

  toCrossChainContext(): CrossChainContext {
    return {
      l2Token: this.l2Token.address,
      l2Bridge: this.l2Bridge.address,
      tokenPortal: this.tokenPortalAddress,
      underlying: this.underlyingERC20Address,
      ethAccount: this.ethAccount,
      ownerAddress: this.ownerAddress,
      inbox: this.l1ContractAddresses.inboxAddress,
      outbox: this.l1ContractAddresses.outboxAddress,
    }
  }
}
