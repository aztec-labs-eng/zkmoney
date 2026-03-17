import {
  MAX_CONTRACT_CLASS_LOGS_PER_TX,
  MAX_ENQUEUED_CALLS_PER_TX,
  MAX_L2_TO_L1_MSGS_PER_TX,
  MAX_NOTE_HASHES_PER_TX,
  MAX_NULLIFIERS_PER_TX,
  MAX_PRIVATE_LOGS_PER_TX,
  MAX_PROTOCOL_CONTRACTS,
  PRIVATE_LOG_SIZE_IN_FIELDS,
} from '@aztec/constants';
import { BlockNumber, SlotNumber } from '@aztec/foundation/branded-types';
import { Fr } from '@aztec/foundation/curves/bn254';
import { GrumpkinScalar, Point } from '@aztec/foundation/curves/grumpkin';
import { EthAddress } from '@aztec/foundation/eth-address';
import { type Serializable, type Tuple, assertLength, mapTuple } from '@aztec/foundation/serialize';
import type { MembershipWitness } from '@aztec/foundation/trees';
import { FunctionSelector } from '@aztec/stdlib/abi';
import type { PublicDataWrite } from '@aztec/stdlib/avm';
import { AztecAddress } from '@aztec/stdlib/aztec-address';
import { Gas, GasFees, GasSettings } from '@aztec/stdlib/gas';
import {
  ClaimedLengthArray,
  CountedLogHash,
  LogHash,
  PrivateToPublicAccumulatedData,
  PrivateToPublicKernelCircuitPublicInputs,
  PrivateToRollupAccumulatedData,
  PrivateToRollupKernelCircuitPublicInputs,
  PublicCallRequest,
  PublicCallRequestArrayLengths,
  ScopedCountedLogHash,
  ScopedLogHash,
} from '@aztec/stdlib/kernel';
import { PrivateLog } from '@aztec/stdlib/logs';
import {
  CountedL2ToL1Message,
  L2ToL1Message,
  ScopedCountedL2ToL1Message,
  ScopedL2ToL1Message,
} from '@aztec/stdlib/messaging';
import {
  AppendOnlyTreeSnapshot,
  type NullifierLeafPreimage,
  type PublicDataTreeLeafPreimage,
} from '@aztec/stdlib/trees';
import {
  BlockHeader,
  GlobalVariables,
  PartialStateReference,
  PrivateTxConstantData,
  ProtocolContracts,
  StateReference,
  TxConstantData,
  TxContext,
} from '@aztec/stdlib/tx';
import type { UInt64 } from '@aztec/stdlib/types';
import type { VerificationKeyAsFields, VkData } from '@aztec/stdlib/vks';

import type {
  AppendOnlyTreeSnapshot as AppendOnlyTreeSnapshotNoir,
  BlockHeader as BlockHeaderNoir,
  ClaimedLengthArray as ClaimedLengthArrayNoir,
  Counted,
  FixedLengthArray,
  FunctionSelector as FunctionSelectorNoir,
  GasFees as GasFeesNoir,
  Gas as GasNoir,
  GasSettings as GasSettingsNoir,
  GlobalVariables as GlobalVariablesNoir,
  EmbeddedCurveScalar as GrumpkinScalarNoir,
  L2ToL1Message as L2ToL1MessageNoir,
  LogHash as LogHashNoir,
  MembershipWitness as MembershipWitnessNoir,
  AztecAddress as NoirAztecAddress,
  EthAddress as NoirEthAddress,
  Field as NoirField,
  EmbeddedCurvePoint as NoirPoint,
  NullifierLeafPreimage as NullifierLeafPreimageNoir,
  PartialStateReference as PartialStateReferenceNoir,
  Log as PrivateLogNoir,
  PrivateToPublicAccumulatedData as PrivateToPublicAccumulatedDataNoir,
  PrivateToPublicKernelCircuitPublicInputs as PrivateToPublicKernelCircuitPublicInputsNoir,
  PrivateToRollupAccumulatedData as PrivateToRollupAccumulatedDataNoir,
  PrivateToRollupKernelCircuitPublicInputs as PrivateToRollupKernelCircuitPublicInputsNoir,
  PrivateTxConstantData as PrivateTxConstantDataNoir,
  ProtocolContracts as ProtocolContractsNoir,
  PublicCallRequestArrayLengths as PublicCallRequestArrayLengthsNoir,
  PublicCallRequest as PublicCallRequestNoir,
  PublicDataTreeLeafPreimage as PublicDataTreeLeafPreimageNoir,
  PublicDataWrite as PublicDataWriteNoir,
  Scoped,
  StateReference as StateReferenceNoir,
  TxConstantData as TxConstantDataNoir,
  TxContext as TxContextNoir,
  u64 as U64Noir,
  VerificationKey as VerificationKeyNoir,
  VkData as VkDataNoir,
} from './types.js';

/* eslint-disable camelcase */

export function mapFieldToNoir(field: Fr): NoirField {
  return field.toString();
}

export function mapFieldFromNoir(field: NoirField): Fr {
  return Fr.fromHexString(field);
}

export function mapBigIntToNoir(bigInt: bigint): NoirField {
  return new Fr(bigInt).toString();
}

export function mapBigIntFromNoir(field: NoirField): bigint {
  return Fr.fromHexString(field).toBigInt();
}

export function mapWrappedFieldToNoir(field: Fr): { inner: NoirField } {
  return { inner: mapFieldToNoir(field) };
}

export function mapWrappedFieldFromNoir(wrappedField: { inner: NoirField }): Fr {
  return mapFieldFromNoir(wrappedField.inner);
}

export function mapU64ToNoir(u64: UInt64): U64Noir {
  return mapBigIntToNoir(u64);
}

export function mapU64FromNoir(u64: U64Noir): UInt64 {
  return mapBigIntFromNoir(u64);
}

export function mapNumberFromNoir(number: NoirField): number {
  return Number(Fr.fromHexString(number).toBigInt());
}

export function mapNumberToNoir(number: number): NoirField {
  return new Fr(BigInt(number)).toString();
}

export function mapPointToNoir(point: Point): NoirPoint {
  return {
    x: mapFieldToNoir(point.x),
    y: mapFieldToNoir(point.y),
    is_infinite: point.isInfinite,
  };
}

export function mapPointFromNoir(point: NoirPoint): Point {
  return new Point(mapFieldFromNoir(point.x), mapFieldFromNoir(point.y), point.is_infinite);
}

export function mapGrumpkinScalarToNoir(privateKey: GrumpkinScalar): GrumpkinScalarNoir {
  return {
    hi: mapFieldToNoir(privateKey.hi),
    lo: mapFieldToNoir(privateKey.lo),
  };
}

export function mapGrumpkinScalarFromNoir(privateKey: GrumpkinScalarNoir): GrumpkinScalar {
  return GrumpkinScalar.fromHighLow(mapFieldFromNoir(privateKey.hi), mapFieldFromNoir(privateKey.lo));
}

export function mapAztecAddressToNoir(address: AztecAddress): NoirAztecAddress {
  return {
    inner: mapFieldToNoir(address.toField()),
  };
}

export function mapAztecAddressFromNoir(address: NoirAztecAddress): AztecAddress {
  return AztecAddress.fromField(mapFieldFromNoir(address.inner));
}

export function mapEthAddressToNoir(address: EthAddress): NoirEthAddress {
  return {
    inner: mapFieldToNoir(address.toField()),
  };
}

export function mapEthAddressFromNoir(address: NoirEthAddress): EthAddress {
  return EthAddress.fromField(mapFieldFromNoir(address.inner));
}

export function mapGasFromNoir(gasUsed: GasNoir): Gas {
  return Gas.from({
    daGas: mapNumberFromNoir(gasUsed.da_gas),
    l2Gas: mapNumberFromNoir(gasUsed.l2_gas),
  });
}

export function mapGasToNoir(gasUsed: Gas): GasNoir {
  return {
    da_gas: mapNumberToNoir(gasUsed.daGas),
    l2_gas: mapNumberToNoir(gasUsed.l2Gas),
  };
}

export function mapGasSettingsFromNoir(gasSettings: GasSettingsNoir): GasSettings {
  return new GasSettings(
    mapGasFromNoir(gasSettings.gas_limits),
    mapGasFromNoir(gasSettings.teardown_gas_limits),
    mapGasFeesFromNoir(gasSettings.max_fees_per_gas),
    mapGasFeesFromNoir(gasSettings.max_priority_fees_per_gas),
  );
}

export function mapGasSettingsToNoir(gasSettings: GasSettings): GasSettingsNoir {
  return {
    gas_limits: mapGasToNoir(gasSettings.gasLimits),
    teardown_gas_limits: mapGasToNoir(gasSettings.teardownGasLimits),
    max_fees_per_gas: mapGasFeesToNoir(gasSettings.maxFeesPerGas),
    max_priority_fees_per_gas: mapGasFeesToNoir(gasSettings.maxPriorityFeesPerGas),
  };
}

export function mapGasFeesToNoir(gasFees: GasFees): GasFeesNoir {
  return {
    fee_per_da_gas: mapBigIntToNoir(gasFees.feePerDaGas),
    fee_per_l2_gas: mapBigIntToNoir(gasFees.feePerL2Gas),
  };
}

export function mapGasFeesFromNoir(gasFees: GasFeesNoir): GasFees {
  return new GasFees(mapBigIntFromNoir(gasFees.fee_per_da_gas), mapBigIntFromNoir(gasFees.fee_per_l2_gas));
}

export function mapPrivateLogToNoir(log: PrivateLog): PrivateLogNoir {
  return {
    fields: mapTuple(log.fields, mapFieldToNoir),
    length: mapNumberToNoir(log.emittedLength),
  };
}

export function mapPrivateLogFromNoir(log: PrivateLogNoir) {
  return new PrivateLog(
    mapTupleFromNoir(log.fields, PRIVATE_LOG_SIZE_IN_FIELDS, mapFieldFromNoir),
    mapNumberFromNoir(log.length),
  );
}

export function mapTupleFromNoir<T, N extends number, M>(
  noirArray: T[],
  length: N,
  mapper: (item: T) => M,
): Tuple<M, N> {
  if (noirArray.length != length) {
    throw new Error(`Expected ${length} items, got ${noirArray.length}`);
  }
  return Array.from({ length }, (_, idx) => mapper(noirArray[idx])) as Tuple<M, N>;
}

export function mapTupleToNoir<T, M, N extends number>(
  tuple: Tuple<T, N>,
  mapper: (item: T) => M,
): FixedLengthArray<M, N> {
  return mapTuple(tuple, mapper) as FixedLengthArray<M, N>;
}

export function mapFieldArrayToNoir<N extends number>(
  array: Fr[],
  length: N = array.length as N,
): FixedLengthArray<string, N> {
  return mapTupleToNoir(assertLength(array, length), mapFieldToNoir);
}

export function mapClaimedLengthArrayFromNoir<T extends Serializable, N extends number, S>(
  claimedLengthArray: ClaimedLengthArrayNoir<N, S>,
  mapper: (item: S) => T,
): ClaimedLengthArray<T, N> {
  const array = mapTupleFromNoir(claimedLengthArray.array, claimedLengthArray.array.length, mapper) as Tuple<T, N>;
  const claimedLength = mapNumberFromNoir(claimedLengthArray.length);
  return new ClaimedLengthArray(array, claimedLength);
}

export function mapClaimedLengthArrayToNoir<T extends Serializable, N extends number, S>(
  claimedLengthArray: ClaimedLengthArray<T, N>,
  mapper: (item: T) => S,
): ClaimedLengthArrayNoir<N, S> {
  return {
    array: mapTupleToNoir(claimedLengthArray.array, mapper),
    length: mapNumberToNoir(claimedLengthArray.claimedLength),
  };
}

export function mapAppendOnlyTreeSnapshotFromNoir(snapshot: AppendOnlyTreeSnapshotNoir): AppendOnlyTreeSnapshot {
  return new AppendOnlyTreeSnapshot(
    mapFieldFromNoir(snapshot.root),
    mapNumberFromNoir(snapshot.next_available_leaf_index),
  );
}

export function mapAppendOnlyTreeSnapshotToNoir(snapshot: AppendOnlyTreeSnapshot): AppendOnlyTreeSnapshotNoir {
  return {
    root: mapFieldToNoir(snapshot.root),
    next_available_leaf_index: mapFieldToNoir(new Fr(snapshot.nextAvailableLeafIndex)),
  };
}

export function mapBlockHeaderToNoir(header: BlockHeader): BlockHeaderNoir {
  return {
    last_archive: mapAppendOnlyTreeSnapshotToNoir(header.lastArchive),
    state: mapStateReferenceToNoir(header.state),
    sponge_blob_hash: mapFieldToNoir(header.spongeBlobHash),
    global_variables: mapGlobalVariablesToNoir(header.globalVariables),
    total_fees: mapFieldToNoir(header.totalFees),
    total_mana_used: mapFieldToNoir(header.totalManaUsed),
  };
}

export function mapBlockHeaderFromNoir(header: BlockHeaderNoir): BlockHeader {
  return new BlockHeader(
    mapAppendOnlyTreeSnapshotFromNoir(header.last_archive),
    mapStateReferenceFromNoir(header.state),
    mapFieldFromNoir(header.sponge_blob_hash),
    mapGlobalVariablesFromNoir(header.global_variables),
    mapFieldFromNoir(header.total_fees),
    mapFieldFromNoir(header.total_mana_used),
  );
}

function mapL2ToL1MessageToNoir(message: L2ToL1Message): L2ToL1MessageNoir {
  return {
    recipient: mapEthAddressToNoir(message.recipient),
    content: mapFieldToNoir(message.content),
  };
}

function mapL2ToL1MessageFromNoir(message: L2ToL1MessageNoir) {
  return new L2ToL1Message(mapEthAddressFromNoir(message.recipient), mapFieldFromNoir(message.content));
}

export function mapCountedL2ToL1MessageToNoir(message: CountedL2ToL1Message): Counted<L2ToL1MessageNoir> {
  return {
    inner: mapL2ToL1MessageToNoir(message.message),
    counter: mapNumberToNoir(message.counter),
  };
}

function mapCountedL2ToL1MessageFromNoir(message: Counted<L2ToL1MessageNoir>) {
  return new CountedL2ToL1Message(mapL2ToL1MessageFromNoir(message.inner), mapNumberFromNoir(message.counter));
}

export function mapScopedL2ToL1MessageToNoir(message: ScopedL2ToL1Message): Scoped<L2ToL1MessageNoir> {
  return {
    inner: mapL2ToL1MessageToNoir(message.message),
    contract_address: mapAztecAddressToNoir(message.contractAddress),
  };
}

export function mapScopedL2ToL1MessageFromNoir(message: Scoped<L2ToL1MessageNoir>) {
  return new ScopedL2ToL1Message(
    mapL2ToL1MessageFromNoir(message.inner),
    mapAztecAddressFromNoir(message.contract_address),
  );
}

export function mapScopedCountedL2ToL1MessageToNoir(
  message: ScopedCountedL2ToL1Message,
): Scoped<Counted<L2ToL1MessageNoir>> {
  return {
    inner: mapCountedL2ToL1MessageToNoir(message.inner),
    contract_address: mapAztecAddressToNoir(message.contractAddress),
  };
}

export function mapScopedCountedL2ToL1MessageFromNoir(message: Scoped<Counted<L2ToL1MessageNoir>>) {
  return new ScopedCountedL2ToL1Message(
    mapCountedL2ToL1MessageFromNoir(message.inner),
    mapAztecAddressFromNoir(message.contract_address),
  );
}

export function mapFunctionSelectorToNoir(functionSelector: FunctionSelector): FunctionSelectorNoir {
  return {
    inner: mapFieldToNoir(functionSelector.toField()),
  };
}

export function mapFunctionSelectorFromNoir(functionSelector: FunctionSelectorNoir): FunctionSelector {
  return FunctionSelector.fromField(mapFieldFromNoir(functionSelector.inner));
}

export function mapPublicCallRequestFromNoir(request: PublicCallRequestNoir) {
  return new PublicCallRequest(
    mapAztecAddressFromNoir(request.msg_sender),
    mapAztecAddressFromNoir(request.contract_address),
    request.is_static_call,
    mapFieldFromNoir(request.calldata_hash),
  );
}

export function mapPublicCallRequestToNoir(request: PublicCallRequest): PublicCallRequestNoir {
  return {
    msg_sender: mapAztecAddressToNoir(request.msgSender),
    contract_address: mapAztecAddressToNoir(request.contractAddress),
    is_static_call: request.isStaticCall,
    calldata_hash: mapFieldToNoir(request.calldataHash),
  };
}

export function mapPublicCallRequestArrayLengthsToNoir(
  lengths: PublicCallRequestArrayLengths,
): PublicCallRequestArrayLengthsNoir {
  return {
    setup_calls: mapNumberToNoir(lengths.setupCalls),
    app_logic_calls: mapNumberToNoir(lengths.appLogicCalls),
    teardown_call: lengths.teardownCall,
  };
}

export function mapVerificationKeyToNoir<N extends number>(
  key: VerificationKeyAsFields,
  length: N,
): VerificationKeyNoir<N> {
  if (key.key.length !== length) {
    throw new Error(`Expected ${length} fields, got ${key.key.length}`);
  }
  return {
    key: key.key.map(mapFieldToNoir) as FixedLengthArray<NoirField, N>,
    hash: mapFieldToNoir(key.hash),
  };
}

export function mapVkDataToNoir<N extends number>(vkData: VkData, length: N): VkDataNoir<N> {
  return {
    vk: mapVerificationKeyToNoir<N>(vkData.vk.keyAsFields, length),
    leaf_index: mapFieldToNoir(new Fr(vkData.leafIndex)),
    sibling_path: mapTuple(vkData.siblingPath, mapFieldToNoir),
  };
}

export function mapGlobalVariablesToNoir(globalVariables: GlobalVariables): GlobalVariablesNoir {
  return {
    chain_id: mapFieldToNoir(globalVariables.chainId),
    version: mapFieldToNoir(globalVariables.version),
    block_number: mapNumberToNoir(globalVariables.blockNumber),
    slot_number: mapFieldToNoir(new Fr(globalVariables.slotNumber)),
    timestamp: mapBigIntToNoir(globalVariables.timestamp),
    coinbase: mapEthAddressToNoir(globalVariables.coinbase),
    fee_recipient: mapAztecAddressToNoir(globalVariables.feeRecipient),
    gas_fees: mapGasFeesToNoir(globalVariables.gasFees),
  };
}

export function mapGlobalVariablesFromNoir(globalVariables: GlobalVariablesNoir): GlobalVariables {
  return new GlobalVariables(
    mapFieldFromNoir(globalVariables.chain_id),
    mapFieldFromNoir(globalVariables.version),
    BlockNumber(mapNumberFromNoir(globalVariables.block_number)),
    SlotNumber(mapFieldFromNoir(globalVariables.slot_number).toNumber()),
    mapBigIntFromNoir(globalVariables.timestamp),
    mapEthAddressFromNoir(globalVariables.coinbase),
    mapAztecAddressFromNoir(globalVariables.fee_recipient),
    mapGasFeesFromNoir(globalVariables.gas_fees),
  );
}

export function mapStateReferenceToNoir(stateReference: StateReference): StateReferenceNoir {
  return {
    l1_to_l2_message_tree: mapAppendOnlyTreeSnapshotToNoir(stateReference.l1ToL2MessageTree),
    partial: mapPartialStateReferenceToNoir(stateReference.partial),
  };
}

export function mapStateReferenceFromNoir(stateReference: StateReferenceNoir): StateReference {
  return new StateReference(
    mapAppendOnlyTreeSnapshotFromNoir(stateReference.l1_to_l2_message_tree),
    mapPartialStateReferenceFromNoir(stateReference.partial),
  );
}

export function mapPartialStateReferenceToNoir(
  partialStateReference: PartialStateReference,
): PartialStateReferenceNoir {
  return {
    note_hash_tree: mapAppendOnlyTreeSnapshotToNoir(partialStateReference.noteHashTree),
    nullifier_tree: mapAppendOnlyTreeSnapshotToNoir(partialStateReference.nullifierTree),
    public_data_tree: mapAppendOnlyTreeSnapshotToNoir(partialStateReference.publicDataTree),
  };
}

export function mapPartialStateReferenceFromNoir(
  partialStateReference: PartialStateReferenceNoir,
): PartialStateReference {
  return new PartialStateReference(
    mapAppendOnlyTreeSnapshotFromNoir(partialStateReference.note_hash_tree),
    mapAppendOnlyTreeSnapshotFromNoir(partialStateReference.nullifier_tree),
    mapAppendOnlyTreeSnapshotFromNoir(partialStateReference.public_data_tree),
  );
}

export function mapNullifierLeafPreimageToNoir(
  nullifierLeafPreimage: NullifierLeafPreimage,
): NullifierLeafPreimageNoir {
  return {
    nullifier: mapFieldToNoir(nullifierLeafPreimage.leaf.nullifier),
    next_nullifier: mapFieldToNoir(nullifierLeafPreimage.nextKey),
    next_index: mapNumberToNoir(Number(nullifierLeafPreimage.nextIndex)),
  };
}

export function mapPublicDataTreePreimageToNoir(preimage: PublicDataTreeLeafPreimage): PublicDataTreeLeafPreimageNoir {
  return {
    slot: mapFieldToNoir(preimage.leaf.slot),
    value: mapFieldToNoir(preimage.leaf.value),
    next_slot: mapFieldToNoir(preimage.nextKey),
    next_index: mapNumberToNoir(Number(preimage.nextIndex)),
  };
}

export function mapMembershipWitnessToNoir<N extends number>(witness: MembershipWitness<N>): MembershipWitnessNoir<N> {
  const siblingPath = mapTuple(witness.siblingPath, mapFieldToNoir) as FixedLengthArray<NoirField, N>;
  return {
    leaf_index: witness.leafIndex.toString(),
    sibling_path: siblingPath,
  };
}

function mapLogHashToNoir(logHash: LogHash): LogHashNoir {
  return {
    value: mapFieldToNoir(logHash.value),
    length: mapNumberToNoir(logHash.length),
  };
}

function mapLogHashFromNoir(logHash: LogHashNoir): LogHash {
  return new LogHash(mapFieldFromNoir(logHash.value), mapNumberFromNoir(logHash.length));
}

export function mapCountedLogHashToNoir(logHash: CountedLogHash): Counted<LogHashNoir> {
  return {
    inner: mapLogHashToNoir(logHash.logHash),
    counter: mapNumberToNoir(logHash.counter),
  };
}

export function mapCountedLogHashFromNoir(countedLogHash: Counted<LogHashNoir>): CountedLogHash {
  return new CountedLogHash(mapLogHashFromNoir(countedLogHash.inner), mapNumberFromNoir(countedLogHash.counter));
}

export function mapScopedLogHashToNoir(scopedLogHash: ScopedLogHash): Scoped<LogHashNoir> {
  return {
    inner: mapLogHashToNoir(scopedLogHash.logHash),
    contract_address: mapAztecAddressToNoir(scopedLogHash.contractAddress),
  };
}

export function mapScopedCountedLogHashToNoir(logHash: ScopedCountedLogHash): Scoped<Counted<LogHashNoir>> {
  return {
    inner: mapCountedLogHashToNoir(logHash.inner),
    contract_address: mapAztecAddressToNoir(logHash.contractAddress),
  };
}

export function mapScopedCountedLogHashFromNoir(scopedCountedLogHash: Scoped<Counted<LogHashNoir>>) {
  return new ScopedCountedLogHash(
    mapCountedLogHashFromNoir(scopedCountedLogHash.inner),
    mapAztecAddressFromNoir(scopedCountedLogHash.contract_address),
  );
}

export function mapScopedLogHashFromNoir(scopedLogHash: Scoped<LogHashNoir>): ScopedLogHash {
  return new ScopedLogHash(
    mapLogHashFromNoir(scopedLogHash.inner),
    mapAztecAddressFromNoir(scopedLogHash.contract_address),
  );
}

export function mapPublicDataWriteToNoir(write: PublicDataWrite): PublicDataWriteNoir {
  return {
    leaf_slot: mapFieldToNoir(write.leafSlot),
    value: mapFieldToNoir(write.value),
  };
}

export function mapPrivateToRollupAccumulatedDataToNoir(
  privateToRollupAccumulatedData: PrivateToRollupAccumulatedData,
): PrivateToRollupAccumulatedDataNoir {
  return {
    note_hashes: mapTuple(privateToRollupAccumulatedData.noteHashes, mapFieldToNoir),
    nullifiers: mapTuple(privateToRollupAccumulatedData.nullifiers, mapFieldToNoir),
    l2_to_l1_msgs: mapTuple(privateToRollupAccumulatedData.l2ToL1Msgs, mapScopedL2ToL1MessageToNoir),
    private_logs: mapTuple(privateToRollupAccumulatedData.privateLogs, mapPrivateLogToNoir),
    contract_class_logs_hashes: mapTuple(
      privateToRollupAccumulatedData.contractClassLogsHashes,
      mapScopedLogHashToNoir,
    ),
  };
}

export function mapPrivateToRollupAccumulatedDataFromNoir(
  privateToRollupAccumulatedData: PrivateToRollupAccumulatedDataNoir,
) {
  return new PrivateToRollupAccumulatedData(
    mapTupleFromNoir(privateToRollupAccumulatedData.note_hashes, MAX_NOTE_HASHES_PER_TX, mapFieldFromNoir),
    mapTupleFromNoir(privateToRollupAccumulatedData.nullifiers, MAX_NULLIFIERS_PER_TX, mapFieldFromNoir),
    mapTupleFromNoir(
      privateToRollupAccumulatedData.l2_to_l1_msgs,
      MAX_L2_TO_L1_MSGS_PER_TX,
      mapScopedL2ToL1MessageFromNoir,
    ),
    mapTupleFromNoir(privateToRollupAccumulatedData.private_logs, MAX_PRIVATE_LOGS_PER_TX, mapPrivateLogFromNoir),

    mapTupleFromNoir(
      privateToRollupAccumulatedData.contract_class_logs_hashes,
      MAX_CONTRACT_CLASS_LOGS_PER_TX,
      mapScopedLogHashFromNoir,
    ),
  );
}

export function mapPrivateToPublicAccumulatedDataFromNoir(data: PrivateToPublicAccumulatedDataNoir) {
  return new PrivateToPublicAccumulatedData(
    mapTupleFromNoir(data.note_hashes, MAX_NOTE_HASHES_PER_TX, mapFieldFromNoir),
    mapTupleFromNoir(data.nullifiers, MAX_NULLIFIERS_PER_TX, mapFieldFromNoir),
    mapTupleFromNoir(data.l2_to_l1_msgs, MAX_L2_TO_L1_MSGS_PER_TX, mapScopedL2ToL1MessageFromNoir),
    mapTupleFromNoir(data.private_logs, MAX_PRIVATE_LOGS_PER_TX, mapPrivateLogFromNoir),
    mapTupleFromNoir(data.contract_class_logs_hashes, MAX_CONTRACT_CLASS_LOGS_PER_TX, mapScopedLogHashFromNoir),
    mapTupleFromNoir(data.public_call_requests, MAX_ENQUEUED_CALLS_PER_TX, mapPublicCallRequestFromNoir),
  );
}

function mapPrivateToPublicAccumulatedDataToNoir(
  data: PrivateToPublicAccumulatedData,
): PrivateToPublicAccumulatedDataNoir {
  return {
    note_hashes: mapTuple(data.noteHashes, mapFieldToNoir),
    nullifiers: mapTuple(data.nullifiers, mapFieldToNoir),
    l2_to_l1_msgs: mapTuple(data.l2ToL1Msgs, mapScopedL2ToL1MessageToNoir),
    private_logs: mapTuple(data.privateLogs, mapPrivateLogToNoir),
    contract_class_logs_hashes: mapTuple(data.contractClassLogsHashes, mapScopedLogHashToNoir),
    public_call_requests: mapTuple(data.publicCallRequests, mapPublicCallRequestToNoir),
  };
}

export function mapTxContextToNoir(txContext: TxContext): TxContextNoir {
  return {
    chain_id: mapFieldToNoir(txContext.chainId),
    version: mapFieldToNoir(txContext.version),
    gas_settings: mapGasSettingsToNoir(txContext.gasSettings),
  };
}

export function mapTxContextFromNoir(txContext: TxContextNoir): TxContext {
  return new TxContext(
    mapFieldFromNoir(txContext.chain_id),
    mapFieldFromNoir(txContext.version),
    mapGasSettingsFromNoir(txContext.gas_settings),
  );
}

export function mapProtocolContractsToNoir(protocolContracts: ProtocolContracts): ProtocolContractsNoir {
  return {
    derived_addresses: mapTuple(protocolContracts.derivedAddresses, mapAztecAddressToNoir),
  };
}

export function mapProtocolContractsFromNoir(protocolContracts: ProtocolContractsNoir): ProtocolContracts {
  return new ProtocolContracts(
    mapTupleFromNoir(protocolContracts.derived_addresses, MAX_PROTOCOL_CONTRACTS, mapAztecAddressFromNoir),
  );
}

export function mapPrivateTxConstantDataToNoir(data: PrivateTxConstantData): PrivateTxConstantDataNoir {
  return {
    anchor_block_header: mapBlockHeaderToNoir(data.anchorBlockHeader),
    tx_context: mapTxContextToNoir(data.txContext),
    vk_tree_root: mapFieldToNoir(data.vkTreeRoot),
    protocol_contracts: mapProtocolContractsToNoir(data.protocolContracts),
  };
}

export function mapPrivateTxConstantDataFromNoir(data: PrivateTxConstantDataNoir): PrivateTxConstantData {
  return new PrivateTxConstantData(
    mapBlockHeaderFromNoir(data.anchor_block_header),
    mapTxContextFromNoir(data.tx_context),
    mapFieldFromNoir(data.vk_tree_root),
    mapProtocolContractsFromNoir(data.protocol_contracts),
  );
}

export function mapTxConstantDataFromNoir(data: TxConstantDataNoir) {
  return new TxConstantData(
    mapBlockHeaderFromNoir(data.anchor_block_header),
    mapTxContextFromNoir(data.tx_context),
    mapFieldFromNoir(data.vk_tree_root),
    mapFieldFromNoir(data.protocol_contracts_hash),
  );
}

export function mapTxConstantDataToNoir(data: TxConstantData): TxConstantDataNoir {
  return {
    anchor_block_header: mapBlockHeaderToNoir(data.anchorBlockHeader),
    tx_context: mapTxContextToNoir(data.txContext),
    vk_tree_root: mapFieldToNoir(data.vkTreeRoot),
    protocol_contracts_hash: mapFieldToNoir(data.protocolContractsHash),
  };
}

export function mapPrivateToRollupKernelCircuitPublicInputsToNoir(
  inputs: PrivateToRollupKernelCircuitPublicInputs,
): PrivateToRollupKernelCircuitPublicInputsNoir {
  return {
    constants: mapTxConstantDataToNoir(inputs.constants),
    end: mapPrivateToRollupAccumulatedDataToNoir(inputs.end),
    gas_used: mapGasToNoir(inputs.gasUsed),
    fee_payer: mapAztecAddressToNoir(inputs.feePayer),
    expiration_timestamp: mapU64ToNoir(inputs.expirationTimestamp),
  };
}

export function mapPrivateToPublicKernelCircuitPublicInputsToNoir(
  inputs: PrivateToPublicKernelCircuitPublicInputs,
): PrivateToPublicKernelCircuitPublicInputsNoir {
  return {
    constants: mapTxConstantDataToNoir(inputs.constants),
    non_revertible_accumulated_data: mapPrivateToPublicAccumulatedDataToNoir(inputs.nonRevertibleAccumulatedData),
    revertible_accumulated_data: mapPrivateToPublicAccumulatedDataToNoir(inputs.revertibleAccumulatedData),
    public_teardown_call_request: mapPublicCallRequestToNoir(inputs.publicTeardownCallRequest),
    gas_used: mapGasToNoir(inputs.gasUsed),
    fee_payer: mapAztecAddressToNoir(inputs.feePayer),
    expiration_timestamp: mapU64ToNoir(inputs.expirationTimestamp),
  };
}
