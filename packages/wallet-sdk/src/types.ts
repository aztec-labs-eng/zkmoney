import { Contract, ContractInstanceWithAddress } from "@aztec/aztec.js"
import type { AbiType, ContractArtifact } from "@aztec/foundation/abi"
import type { ContractInstance } from "@aztec/circuits.js"
// import type { WalletConnectModalSignOptions } from "@walletconnect/modal-sign-html";

export interface SerdeItem<T, S> {
  serialize(value: T): Promise<S>
  deserialize(value: S): Promise<T>
}

export type SerializedFunctionCall = {
  selector: string
  name: string
  type: string
  isStatic: boolean
  to: string
  args: string[]
  returnTypes: AbiType[]
}

export type DappPermissions = {
  chains: number[] // chain ids
  methods: string[] // wallet methods
  events: string[] // wallet events
}

const defaultPermissions: DappPermissions = {
  chains: [1],
  methods: [
    "aztec_connect",
    "aztec_execute",
    "aztec_simulate",
    "aztec_addNote",
    "aztec_addContact",
  ],
  events: ["accountsChanged"],
}

// https://github.com/ChainAgnostic/CAIPs/blob/main/CAIPs/caip-10.md
export type ChainAccount = {
  address: string
  chainId: number
}

export type ConnectResponse = {
  sessionId: string
  approvedPermissions: DappPermissions
  accounts?: ChainAccount[] // Optional chain-specific accounts if requested & approved
}

export type Dapp = {
  name: string
  description?: string
  icon?: string
  url?: string
}

export interface IAction {
  action_type: string // action type
}

interface AddNoteAction extends IAction {
  action_type: "add_note"
  note: string
}

interface AddContactAction extends IAction {
  action_type: "add_contact"
  address: string
  instance?: ContractInstance
  artifact?: ContractArtifact
}

interface CallAction extends IAction {
  action_type: "call"
  contract: string // contract address
  method: string
  args: any[]
}

interface FunctionCallAction extends IAction {
  action_type: "function_call"
  to: string // contract address
  name: string // function name
  selector: string // function selector
  type: string // function type
  isStatic: boolean // whether or not the function is static
  args: any[] // encoded arguments
  returnTypes: unknown[] // return types ABI
}

export type RpcRequestMap = {
  aztec_connect: (dapp: Dapp, permissions: DappPermissions) => Promise<ConnectResponse>

  aztec_execute: (from: string, actions: IAction[]) => string

  aztec_addContract: (from: string, contract: AddContactAction) => string

  aztec_addNote: (from: string, note: AddNoteAction) => string
}

export type RpcRequest<M extends keyof RpcRequestMap> = {
  method: M
  params: Parameters<RpcRequestMap[M]>
}

export type OnRpcConfirmationRequest<K extends keyof RpcRequestMap = keyof RpcRequestMap> = (
  request: RpcRequest<K>,
  controller: AbortController,
) => unknown

export type RpcEventsMap = {
  /**
   * Emitted when the user changes the selected account in wallet UI. It is the `CompleteAddress` of the new selected account.
   */
  accountsChanged: [string]
}

export interface Eip1193Provider {
  request(request: {
    method: string
    params?: unknown[] | Record<string, unknown>
  }): Promise<unknown>
}

export interface TypedEip1193Provider {
  request<M extends keyof RpcRequestMap>(
    request: RpcRequest<M>,
  ): Promise<ReturnType<RpcRequestMap[M]>>
}
