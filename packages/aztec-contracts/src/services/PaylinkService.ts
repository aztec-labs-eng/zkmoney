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
  public async getContractInstance(args: PaylinkInitParams, escrowtype: ContractName){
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
  }


}
