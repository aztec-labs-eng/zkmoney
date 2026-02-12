// This is an MVP for a service that will be used for all the repeatable
// boilerplate code for all the different paylink types

import { BaseAccount } from "@aztec/aztec.js/account";
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js";
import { ServiceBase } from "./ServiceBase.js";
import { TokenService } from "./TokenService.js";
import { FieldLike } from "@aztec/aztec.js/abi";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { ContractService } from "./contractService/index.js";
import { DEFAULT_CONTRACTS } from "./contractService/constants.js";
import { ContractName } from "./contractService/types.js";
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract";
import { Fr } from "@aztec/aztec.js/fields"
import { deriveKeys } from "@aztec/stdlib/keys";
import { frArrayToBase64 } from "../utils/helper.js";
import { ContractBase, ContractFunctionInteraction } from "@aztec/aztec.js/contracts";
import { AuthWitness } from "@aztec/aztec.js/authorization";
import { GasSettings } from "@aztec/stdlib/gas";
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account";
import { ProvenTx } from "../obsidion/ObsidionWalletTest.js";
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants";
import { TxHash } from "@aztec/stdlib/tx";
import { MessageContext } from "@aztec/stdlib/logs";
import assert from "assert";

const DOMAIN = "https://zk.money"
const PATH = "/paylink"

export type PaylinkInitParams = {
  // the amount of the paylink
  amount: bigint
  // the hash is what data is being committed to, for alpha this will the email/ name/ H(name, DOB, etc)
  hash: FieldLike
  // the token that is being used for the paylink, for alpha this will be constant
  token: AztecAddress
  // these are the timestamps that the claimer has the claim the paylink
  // within, this also defines the rules on refunds and cancelling the paylink
  from_claimable: bigint
  until_claimable: bigint
  // There may be occassions where the is a paylink where there is not an asssoicated registry
  // contract that is needed to verify some of the data in the proof provided by the claimer.
  registry_address?: AztecAddress
}

export type PaylinkType = "email" | "zkp_name"

export type PaylinkParams = {
  secret: Fr,
  initHash: Fr,
  txHash: string,
  paylinkType: string,
  amount: bigint,
  ciphertext: Fr[],
}

export class PaylinkService extends ServiceBase {
  private sender: BaseAccount
  private tokenService: TokenService
  private contractService: ContractService // could also just get it from the singleton

  constructor(wallet: ObsidionWallet, sender: BaseAccount, tokenService: TokenService, contractService: ContractService) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.contractService = contractService
  }

  // For a paylink escrow contract, if we dont want to deploy the contract,
  // we are going to need to create the contract instance that we are going to register in
  // the pxe before sending the initialization transaction
  public async getContractInstance(
    args: PaylinkInitParams,
    escrowtype: ContractName
  ){
    const { amount, hash, token, from_claimable, until_claimable, registry_address } = args

    const secret = Fr.random()

    const artifact = await this.contractService.getArtifactForContract(
      escrowtype,
    )

    const instance = await getContractInstanceFromInstantiationParams(
      artifact,
      {
        constructorArgs: [amount, hash, token, from_claimable, until_claimable, registry_address],
        salt: new Fr(0n),
        publicKeys: (await deriveKeys(secret)).publicKeys,
      }
    )

    return { instance, secret, artifact }
  }

  public async consumeNote(
    escrowContract: ContractBase,
    ciphertext: Fr[],
    txHash: TxHash,
  ): Promise<void> {
    const txEffect = (await this.wallet.node.getTxEffect(txHash))
    assert(txEffect, "No tx effect data found")
    const txEffectData = txEffect.data
    const messageContext = MessageContext.fromTxEffectAndRecipient(txEffectData, escrowContract.address)

    assert(escrowContract.methods, "Contract methods not available")
    await escrowContract.methods.process_message!(ciphertext, messageContext.toNoirStruct()).simulate({ from: this.sender.getAddress() })
  }

  public async proveAndExtractCiphertext(
    interaction: ContractFunctionInteraction,
    authWitness: AuthWitness,
  ): Promise<Fr[]> {
    const executionPayload = await interaction.request({ authWitnesses: [authWitness] })

    // TODO: thought we made this part of the wallet?
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await this.wallet.node.getCurrentBaseFees()
    });

    const txRequest = await this.sender.createTxExecutionRequest(
      executionPayload,
      gasSettings,
      {
        txNonce: Fr.random(),
        cancellable: false,
        feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL, // This will be sponsored
      },
    )

    const txProvingResult = await this.wallet.pxe.proveTx(txRequest);
    const provenTx = new ProvenTx(
      this.wallet.node,
      await txProvingResult.toTx(),
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
    );

    const ciphertext = provenTx.offchainEffects[0]!.data.slice(2, PRIVATE_LOG_CIPHERTEXT_LEN)

    return ciphertext
  }

  public generatePaymentLink(
    params: PaylinkParams
  ): string {
    const payload =  PaylinkService.encodePaylink(params)
    return `${DOMAIN}${PATH}#${payload}`
  }

  static encodePaylink(
    params: PaylinkParams
  ){
    const { secret, initHash, txHash, paylinkType, amount, ciphertext } = params
    const secretStr = secret.toString()
    const initHashStr = initHash.toString()
    const txHashStr = txHash
    const paylinkTypeStr = paylinkType
    const amountStr = amount.toString()
    const ciphertextStr = frArrayToBase64(ciphertext)
    const payload = { secret: secretStr, initHash: initHashStr, txHash: txHashStr, paylinkType: paylinkTypeStr, amount: amountStr, ciphertext: ciphertextStr }
    return Buffer.from(JSON.stringify(payload)).toString('base64url')
  }

}
