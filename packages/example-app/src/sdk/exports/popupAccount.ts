import {
  AccountWallet,
  AuthWitness,
  CompleteAddress,
  Fr,
  NodeInfo,
  TxExecutionRequest,
} from "@aztec/aztec.js"
import type { Eip1193Provider, IAction, TypedEip1193Provider } from "../types.js"
import { PXE } from "@aztec/aztec.js/interfaces/pxe"
import { AccountInterface } from "@aztec/aztec.js/account"

// This is a terrible hack. More info here https://discord.com/channels/1144692727120937080/1215729116716728410/1215729116716728410
export class BrowserPopupWallet extends AccountWallet {
  readonly #eip1193Provider: TypedEip1193Provider
  readonly #pendingAuthWitMsgHash: Fr[]
  readonly #address: string

  constructor(eip1193Provider: Eip1193Provider, pxe: PXE, address: string) {
    const account = new Eip1193AccountInterface(
      CompleteAddress.fromString(address),
      {} as NodeInfo,
      [],
    )

    super(pxe, account)
    this.#eip1193Provider = eip1193Provider as TypedEip1193Provider
    this.#pendingAuthWitMsgHash = []
    this.#address = address ?? ""
  }

  async execute_batch(actions: IAction[]) {
    // todo: not this way
    // identify the type of action
    // and call `aztec_execute` or `aztec_send`
    for (const action of actions) {
      await this.sendTx(action)
    }
  }

  async simulate_batch(actions: IAction[]) {
    for (const action of actions) {
      await this.sendTx(action)
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async sendTx(tx: any) {
    const { TxHash } = await import("@aztec/aztec.js")
    // const serializedExecs = await Promise.all(
    //   (tx.executions as ExecutionRequestInit).calls.map((e) => serde.FunctionCall.serialize(e)),
    // )
    // console.log(
    //   "pending authwits: ",
    //   this.#pendingAuthWitMsgHash.map((x) => x.toString()),
    // )
    // const result = await this.#eip1193Provider.request({
    //   method: "aztec_execute",
    //   params: [
    //     {
    //       from: this.account.getAddress().toString(),
    //       calls: serializedExecs,
    //       authWitnesses: this.#pendingAuthWitMsgHash.map((x) => x.toString()),
    //     },
    //   ],
    // })
    // this.#pendingAuthWitMsgHash.splice(0, this.#pendingAuthWitMsgHash.length) // clear
    // console.log("result: ", result)
    return TxHash.fromString("0x123")
    // return TxHash.fromString(result)
  }
}

class Eip1193AccountInterface implements AccountInterface {
  readonly #completeAddress: CompleteAddress

  readonly #nodeInfo: NodeInfo

  readonly #pendingAuthWitMsgHash: Fr[]

  constructor(address: CompleteAddress, nodeInfo: NodeInfo, pendingAuthWitMsgHash: Fr[]) {
    this.#completeAddress = address
    this.#nodeInfo = nodeInfo
    this.#pendingAuthWitMsgHash = pendingAuthWitMsgHash
  }

  getCompleteAddress() {
    return this.#completeAddress
  }

  async createAuthWit(messageHash: Fr) {
    this.#pendingAuthWitMsgHash.push(messageHash)
    return new AuthWitness(Fr.random(), [])
  }

  async createTxExecutionRequest(): Promise<TxExecutionRequest> {
    throw new Error("use account.sendTx")
  }

  getAddress() {
    return this.#completeAddress.address
  }

  getChainId() {
    return new Fr(this.#nodeInfo.l1ChainId)
  }

  getVersion() {
    return new Fr(this.#nodeInfo.protocolVersion)
  }
}
