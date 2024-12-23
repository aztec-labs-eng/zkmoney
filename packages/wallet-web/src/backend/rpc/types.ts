import type { AbiType, ContractArtifact } from "@aztec/foundation/abi"
import { KernelAccountWalletWithKey } from "../kernel"
import { ContractInstance } from "@aztec/circuits.js"

// export interface SerdeItem<T, S> {
//   serialize(value: T): Promise<S>
//   deserialize(value: S): Promise<T>
// }

// export type SerializedFunctionCall = {
//   selector: string
//   name: string
//   type: string
//   isStatic: boolean
//   to: string
//   args: string[]
//   returnTypes: AbiType[]
// }

export type DappPermissions = {
  chains: number[] // chain ids
  methods: string[] // wallet methods
  events: string[] // wallet events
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

// export type RpcRequestMap = {
//   aztec_connect: (dapp: Dapp, permissions: DappPermissions) => Promise<ConnectResponse>

//   aztec_sendTransaction: (request: {
//     /** `AztecAddress` of the account that will send the transaction */
//     from: string
//     /** List of `FunctionCall`s to be executed in the transaction */
//     // TODO: use `FunctionCall.toString` and `FunctionCall.fromString` to serialize/deserialize
//     calls: SerializedFunctionCall[]
//     /** `Fr`[] - auth witnesses required for the transaction */
//     authWitnesses: string[]
//   }) => string

//   aztec_execute: (from: string, actions: IAction[]) => string

//   aztec_addContract: (from: string, contract: AddContactAction) => string

//   aztec_addNote: (from: string, note: AddNoteAction) => string
// }

// export type RpcRequestMap = {
//   /**
//    * @returns the list of `CompleteAddress`es of the connected accounts. The first one must be the selected account.
//    */
//   aztec_requestAccounts: () => string[]
//   /**
//    * @returns the list of `CompleteAddress`es of the connected accounts. The first one must be the selected account.
//    */
//   aztec_accounts: () => string[]
//   /**
//    * Sends a transaction to the blockchain from `request.from` account.
//    * @returns the transaction hash
//    */
//   aztec_sendTransaction: (request: {
//     /** `AztecAddress` of the account that will send the transaction */
//     from: string
//     /** List of `FunctionCall`s to be executed in the transaction */
//     // TODO: use `FunctionCall.toString` and `FunctionCall.fromString` to serialize/deserialize
//     calls: SerializedFunctionCall[]
//     /** `Fr`[] - auth witnesses required for the transaction */
//     authWitnesses: string[]
//   }) => string
//   /**
//    * Refer here for more information <https://forum.aztec.network/t/management-of-secrets-for-token-redeem-shield/4923>
//    *
//    * @returns `Fr` hash of the secret.
//    */
//   aztec_experimental_createSecretHash: (request: {
//     /** `AztecAddress` */
//     from: string
//     /** `AztecAddress` */
//     // TODO: check if this is useful. Does not prevent spam attack but may namespace tokens to narrow down search space.
//     contract: string
//   }) => string
//   /**
//    * Refer here for more information <https://forum.aztec.network/t/management-of-secrets-for-token-redeem-shield/4923>
//    * @returns transaction hash of the redeem tx.
//    */
//   aztec_experimental_tokenRedeemShield: (request: {
//     /** `AztecAddress` of the account that will redeem the shield */
//     from: string
//     /** `AztecAddress` of the token contract */
//     token: string
//     /** `Fr` amount of tokens to redeem */
//     amount: string
//     /** `Fr` hash of the secret */
//     secretHash: string
//     /** `TxHash` of the transaction that redeemed the shield */
//     txHash: string
//   }) => string
// }

// export type RpcRequest<M extends keyof RpcRequestMap> = {
//   method: M
//   params: Parameters<RpcRequestMap[M]>
// }

// export type OnRpcConfirmationRequest<K extends keyof RpcRequestMap = keyof RpcRequestMap> = (
//   request: RpcRequest<K>,
//   controller: AbortController,
// ) => unknown

export type RpcEventsMap = {
  /**
   * Emitted when the user changes the selected account in wallet UI. It is the `CompleteAddress` of the new selected account.
   */
  accountsChanged: [string]
}

// export interface Eip1193Provider {
//   request(request: {
//     method: string
//     params?: unknown[] | Record<string, unknown>
//   }): Promise<unknown>
// }

// export interface TypedEip1193Provider {
//   request<M extends keyof RpcRequestMap>(
//     request: RpcRequest<M>,
//   ): Promise<ReturnType<RpcRequestMap[M]>>
// }

export type ExtraParams = SendTransactionParams | RequestAccountsParams

// Define specific extraParam interfaces
export type SendTransactionParams = {
  // Define properties specific to sendTransaction
  account: KernelAccountWalletWithKey
}

export type RequestAccountsParams = {}

export type ConnectParams = {
  permissions: {
    methods: string[]
    events: string[]
    chains: number[]
  }
  accounts?: ChainAccount[]
}
