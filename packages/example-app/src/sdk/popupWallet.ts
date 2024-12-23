import {
  AccountWallet,
  AuthWitness,
  AztecAddress,
  CompleteAddress,
  ContractInstanceWithAddress,
  Fr,
  NodeInfo,
  TxExecutionRequest,
  TxHash,
} from "@aztec/aztec.js"
import type { IAction } from "./types.js"
import { AccountInterface } from "@aztec/aztec.js/account"
import { AztecProviderRPC } from "./walletmesh/aztec-rpc"
import { ExecutionRequestInit } from "@aztec/aztec.js/entrypoint"
import { serde } from "./utils/serde.js"
import { PartialAddress, PrivateExecutionResult, Tx } from "@aztec/circuit-types"
import { AbiDecoded, ContractArtifact } from "@aztec/foundation/abi"
import { EmptyPXE } from "./utils/emptyPXE.js"

export class BrowserPopupWallet extends AccountWallet {
  readonly #aztecProviderRPC: AztecProviderRPC
  readonly #authwitMsgHashes: string[]
  readonly #address: string

  constructor(aztecProviderRPC: AztecProviderRPC, address: string) {
    const authwitMsgHashes: string[] = []
    super(
      new EmptyPXE(),
      new BrowserPopupAccount(CompleteAddress.fromString(address), authwitMsgHashes),
    )
    this.#aztecProviderRPC = aztecProviderRPC
    this.#authwitMsgHashes = authwitMsgHashes
    this.#address = address ?? ""
  }

  async executeBatch(actions: IAction[]) {}

  async simulateBatch(actions: IAction[]) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async sendTx(exec: any) {
    if (!isExecutionRequestInit(exec)) {
      throw new Error("exec must be of type ExecutionRequestInit")
    }

    const serializedExecs = await Promise.all(
      exec.calls.map((e) => serde.FunctionCall.serialize(e)),
    )
    const result = await this.#aztecProviderRPC.sendTransaction({
      functionCalls: serializedExecs,
      // why sending msg hashes here?
      authwits: this.#authwitMsgHashes,
    })
    this.#authwitMsgHashes.splice(0, this.#authwitMsgHashes.length) // clear
    console.log("result: ", result)

    return TxHash.fromString(result)
  }

  override async proveTx(
    txRequest: TxExecutionRequest,
    privateExecutionResult: PrivateExecutionResult,
  ) {
    if (!("exec" in txRequest)) {
      throw new Error("txRequest must have an exec property")
    }

    if (!isExecutionRequestInit(txRequest.exec)) {
      throw new Error("exec must be of type ExecutionRequestInit")
    }

    // forward exec to `this.sendTx`
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return {
      toTx() {
        return txRequest.exec
      },
    } as any
  }

  override async simulateTx(
    txRequest: TxExecutionRequest,
    simulatePublic: boolean,
    msgSender: AztecAddress,
    skipTxValidation: boolean,
  ) {
    if (!("exec" in txRequest)) {
      throw new Error("txRequest must have an exec property")
    }

    if (!isExecutionRequestInit(txRequest.exec)) {
      throw new Error("exec must be of type ExecutionRequestInit")
    }

    // forward exec to `this.proveTx`
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { exec: txRequest.exec } as any
    // TODO: simulate tx ( constrained )
    // if msg.sender is AztecAddress.ZERO or ONE or whatever defined value,
    // then simulate tx ( unconstrained )
    // const serializedExecs = await Promise.all(
    //   txRequest.exec.calls.map((e) => serde.FunctionCall.serialize(e)),
    // )
    // const result = await this.#aztecProviderRPC.sendTransaction({
    //   functionCalls: serializedExecs,
    //   authwits: this.#authwitMsgHashes,
    // })
  }

  override async createTxExecutionRequest(exec: ExecutionRequestInit) {
    // forward exec to `this.simulateTx`
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { exec } as any
  }

  override async simulateUnconstrained(
    functionName: string,
    args: any[],
    to: AztecAddress,
    from?: AztecAddress | undefined,
  ): Promise<AbiDecoded> {
    const result = await this.#aztecProviderRPC.simulateTransaction({
      contractAddress: to.toString(),
      functionName,
      args,
    })

    // TODO: convert unknown result to AbiDecoded
    return result as AbiDecoded
  }

  override registerContract(contract: {
    /** Instance */ instance: ContractInstanceWithAddress
    /** Associated artifact */ artifact?: ContractArtifact
  }): Promise<void> {
    // TODO: implement
    // TODO: throw if returned type of inner rpc call is false
    return Promise.resolve()
  }

  override registerContractClass(artifact: ContractArtifact): Promise<void> {
    // TODO: implement
    // TODO: throw if returned type of inner rpc call is false
    return Promise.resolve()
  }

  override registerAccount(
    secretKey: Fr,
    partialAddress: PartialAddress,
  ): Promise<CompleteAddress> {
    // TODO: implement
    return Promise.resolve({} as CompleteAddress)
  }

  override registerContact(address: AztecAddress): Promise<AztecAddress> {
    // TODO: implement
    return Promise.resolve({} as AztecAddress)
  }

  override isL1ToL2MessageSynced(l1ToL2Message: Fr): Promise<boolean> {
    throw new Error("not supported")
  }

  // // When app wants wallet to create a new authwit for whatever reason
  // // e.g. general delegation and delegation in fee payment,
  // // instead of doing so in sendTx flow, what to do?
  // override createAuthWit(messageHash: Fr): Promise<AuthWitness> {
  //   throw new Error("not supported")

  //   // lets say....
  //   // first store it here.
  //   this.account.createAuthWit(messageHash)
  //   // rpc call?
  // }
}

class BrowserPopupAccount implements AccountInterface {
  readonly #completeAddress: CompleteAddress
  readonly #nodeInfo = {} as NodeInfo
  readonly #authwitMsgHashes: string[]

  constructor(address: CompleteAddress, authwitMsgHashes: string[]) {
    this.#completeAddress = address
    this.#authwitMsgHashes = authwitMsgHashes
    this.loadAuthWitMsgHashes()
  }

  loadAuthWitMsgHashes() {
    const pendingAuthWits = localStorage.getItem("authwitMsgHashes")
    if (pendingAuthWits) {
      this.#authwitMsgHashes.push(...JSON.parse(pendingAuthWits))
    }
  }

  async createAuthWit(messageHash: Fr) {
    console.log("[BrowserPopupAccount] createAuthWit...")
    this.#authwitMsgHashes.push(messageHash.toString())
    // save this in local storage
    localStorage.setItem("authwitMsgHashes", JSON.stringify(this.#authwitMsgHashes))
    return new AuthWitness(Fr.ZERO, [])
  }

  async createTxExecutionRequest(): Promise<TxExecutionRequest> {
    throw new Error("use account.sendTx")
  }

  getAddress() {
    return this.#completeAddress.address
  }

  getCompleteAddress() {
    return this.#completeAddress
  }

  getChainId() {
    return new Fr(this.#nodeInfo.l1ChainId) // get from wallet?
  }

  getVersion() {
    return new Fr(this.#nodeInfo.protocolVersion) // get from wallet?
  }
}

/**
 * Type guard to check if an object is of type ExecutionRequestInit.
 * @param obj - The object to check.
 * @returns True if obj is ExecutionRequestInit, otherwise false.
 */
function isExecutionRequestInit(obj: any): obj is ExecutionRequestInit {
  return (
    obj &&
    Array.isArray(obj.calls) &&
    (obj.authWitnesses === undefined || Array.isArray(obj.authWitnesses)) &&
    (obj.packedArguments === undefined || Array.isArray(obj.packedArguments)) &&
    typeof obj.fee === "object" &&
    (obj.nonce === undefined || typeof obj.nonce === "object") &&
    typeof obj.cancellable === "boolean"
  )
}
