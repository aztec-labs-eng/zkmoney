import {
  AuthWitness,
  EventMetadataDefinition,
  ExtendedNote,
  GetUnencryptedLogsResponse,
  IncomingNotesFilter,
  L2Block,
  LogFilter,
  PXE,
  PXEInfo,
  PrivateExecutionResult,
  SiblingPath,
  Tx,
  TxExecutionRequest,
  TxHash,
  TxProvingResult,
  TxReceipt,
  TxSimulationResult,
  UniqueNote,
} from "@aztec/circuit-types"
import {
  AztecAddress,
  CompleteAddress,
  ContractClassWithId,
  ContractInstanceWithAddress,
  Fr,
  GasFees,
  L1_TO_L2_MSG_TREE_HEIGHT,
  NodeInfo,
  PartialAddress,
  Point,
} from "@aztec/circuits.js"
import { AbiDecoded, ContractArtifact } from "@aztec/foundation/abi"

/**
 * EmptyPXE is a stub implementation of the PXE interface.
 * Each method throws an error indicating it is unsupported.
 */
export class EmptyPXE implements PXE {
  async getPXEInfo(): Promise<PXEInfo> {
    throw new Error("getPXEInfo is unsupported")
  }

  async getContractInstance(
    address: AztecAddress,
  ): Promise<ContractInstanceWithAddress | undefined> {
    throw new Error("getContractInstance is unsupported")
  }

  async getContractClass(id: Fr): Promise<ContractClassWithId | undefined> {
    throw new Error("getContractClass is unsupported")
  }

  async getContractArtifact(id: Fr): Promise<ContractArtifact | undefined> {
    throw new Error("getContractArtifact is unsupported")
  }

  async addCapsule(capsule: Fr[]): Promise<void> {
    throw new Error("addCapsule is unsupported")
  }

  async registerAccount(secretKey: Fr, partialAddress: PartialAddress): Promise<CompleteAddress> {
    throw new Error("registerAccount is unsupported")
  }

  async getRegisteredAccounts(): Promise<CompleteAddress[]> {
    throw new Error("getRegisteredAccounts is unsupported")
  }

  async getRegisteredAccount(address: AztecAddress): Promise<CompleteAddress | undefined> {
    throw new Error("getRegisteredAccount is unsupported")
  }

  async registerContact(address: AztecAddress): Promise<AztecAddress> {
    throw new Error("registerContact is unsupported")
  }

  async getContacts(): Promise<AztecAddress[]> {
    throw new Error("getContacts is unsupported")
  }

  async removeContact(address: AztecAddress): Promise<void> {
    throw new Error("removeContact is unsupported")
  }

  async registerContract(contract: {
    instance: ContractInstanceWithAddress
    artifact?: ContractArtifact
  }): Promise<void> {
    throw new Error("registerContract is unsupported")
  }

  async registerContractClass(artifact: ContractArtifact): Promise<void> {
    throw new Error("registerContractClass is unsupported")
  }

  async getContracts(): Promise<AztecAddress[]> {
    throw new Error("getContracts is unsupported")
  }

  async proveTx(
    txRequest: TxExecutionRequest,
    privateExecutionResult: PrivateExecutionResult,
  ): Promise<TxProvingResult> {
    throw new Error("proveTx is unsupported")
  }

  async simulateTx(
    txRequest: TxExecutionRequest,
    simulatePublic: boolean,
    msgSender?: AztecAddress,
    skipTxValidation?: boolean,
    profile?: boolean,
  ): Promise<TxSimulationResult> {
    throw new Error("simulateTx is unsupported")
  }

  async sendTx(tx: Tx): Promise<TxHash> {
    throw new Error("sendTx is unsupported")
  }

  async getTxEffect(txHash: TxHash): Promise<any> {
    throw new Error("getTxEffect is unsupported")
  }

  async getTxReceipt(txHash: TxHash): Promise<TxReceipt> {
    throw new Error("getTxReceipt is unsupported")
  }

  async getIncomingNotes(filter: IncomingNotesFilter): Promise<UniqueNote[]> {
    throw new Error("getIncomingNotes is unsupported")
  }

  async getPublicStorageAt(contract: AztecAddress, storageSlot: Fr): Promise<any> {
    throw new Error("getPublicStorageAt is unsupported")
  }

  async addNote(note: ExtendedNote): Promise<void> {
    throw new Error("addNote is unsupported")
  }

  async addNullifiedNote(note: ExtendedNote): Promise<void> {
    throw new Error("addNullifiedNote is unsupported")
  }

  async getBlock(number: number): Promise<L2Block | undefined> {
    throw new Error("getBlock is unsupported")
  }

  async getCurrentBaseFees(): Promise<GasFees> {
    throw new Error("getCurrentBaseFees is unsupported")
  }

  async simulateUnconstrained(
    functionName: string,
    args: any[],
    to: AztecAddress,
    from?: AztecAddress,
  ): Promise<AbiDecoded> {
    throw new Error("simulateUnconstrained is unsupported")
  }

  async getUnencryptedLogs(filter: LogFilter): Promise<GetUnencryptedLogsResponse> {
    throw new Error("getUnencryptedLogs is unsupported")
  }

  async getContractClassLogs(filter: LogFilter): Promise<GetUnencryptedLogsResponse> {
    throw new Error("getContractClassLogs is unsupported")
  }

  async getBlockNumber(): Promise<number> {
    throw new Error("getBlockNumber is unsupported")
  }

  async getProvenBlockNumber(): Promise<number> {
    throw new Error("getProvenBlockNumber is unsupported")
  }

  async getNodeInfo(): Promise<NodeInfo> {
    throw new Error("getNodeInfo is unsupported")
  }

  async addAuthWitness(authWitness: AuthWitness): Promise<void> {
    throw new Error("addAuthWitness is unsupported")
  }

  async getAuthWitness(messageHash: Fr): Promise<Fr[]> {
    throw new Error("getAuthWitness is unsupported")
  }

  async isContractClassPubliclyRegistered(id: Fr): Promise<boolean> {
    throw new Error("isContractClassPubliclyRegistered is unsupported")
  }

  async isContractPubliclyDeployed(address: AztecAddress): Promise<boolean> {
    throw new Error("isContractPubliclyDeployed is unsupported")
  }

  async isContractInitialized(address: AztecAddress): Promise<boolean> {
    throw new Error("isContractInitialized is unsupported")
  }

  async getEncryptedEvents<T>(
    event: EventMetadataDefinition,
    from: number,
    limit: number,
    vpks: Point[] = [],
  ): Promise<T[]> {
    throw new Error("getEncryptedEvents is unsupported")
  }

  async getUnencryptedEvents<T>(
    event: EventMetadataDefinition,
    from: number,
    limit: number,
  ): Promise<T[]> {
    throw new Error("getUnencryptedEvents is unsupported")
  }

  async getL1ToL2MembershipWitness(
    contractAddress: AztecAddress,
    messageHash: Fr,
    secret: Fr,
  ): Promise<[bigint, SiblingPath<typeof L1_TO_L2_MSG_TREE_HEIGHT>]> {
    throw new Error("getL1ToL2MembershipWitness is unsupported")
  }

  async isL1ToL2MessageSynced(l1ToL2Message: Fr): Promise<boolean> {
    throw new Error("isL1ToL2MessageSynced is unsupported")
  }
}
