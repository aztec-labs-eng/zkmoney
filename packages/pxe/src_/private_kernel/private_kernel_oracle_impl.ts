import { NOTE_HASH_TREE_HEIGHT, PUBLIC_DATA_TREE_HEIGHT, VK_TREE_HEIGHT } from '@aztec/constants';
import type { Fr, GrumpkinScalar, Point } from '@aztec/foundation/fields';
import { createLogger } from '@aztec/foundation/log';
import type { Tuple } from '@aztec/foundation/serialize';
import { MembershipWitness } from '@aztec/foundation/trees';
import type { KeyStore } from '@aztec/key-store';
import { getVKIndex, getVKSiblingPath } from '@aztec/noir-protocol-circuits-types/vk-tree';
import { ProtocolContractAddress } from '@aztec/protocol-contracts';
import type { FunctionSelector } from '@aztec/stdlib/abi';
import type { AztecAddress } from '@aztec/stdlib/aztec-address';
import type { L2BlockNumber } from '@aztec/stdlib/block';
import { computeContractClassIdPreimage, computeSaltedInitializationHash } from '@aztec/stdlib/contract';
import { DelayedPublicMutableValues, DelayedPublicMutableValuesWithHash } from '@aztec/stdlib/delayed-public-mutable';
import { computePublicDataTreeLeafSlot } from '@aztec/stdlib/hash';
import type { AztecNode } from '@aztec/stdlib/interfaces/client';
import { UpdatedClassIdHints } from '@aztec/stdlib/kernel';
import type { NullifierMembershipWitness } from '@aztec/stdlib/trees';
import type { VerificationKeyAsFields } from '@aztec/stdlib/vks';

import { readDelayedPublicMutableValuesParallel } from '../contract_function_simulator/oracle/private_execution.js';
import type { ExecutionDataProvider } from '../contract_function_simulator/execution_data_provider.js';
import type { ContractDataProvider } from '../storage/index.js';
import type { PrivateKernelOracle } from './private_kernel_oracle.js';
import { perfLog } from "../utils/perf_logger.js";

// TODO: Block number should not be "latest".
// It should be fixed at the time the proof is being simulated. I.e., it should be the same as the value defined in the constant data.

/**
 * A data oracle that provides information needed for simulating a transaction.
 */
export class PrivateKernelOracleImpl implements PrivateKernelOracle {
  constructor(
    private contractDataProvider: ContractDataProvider,
    private keyStore: KeyStore,
    private node: AztecNode,
    private executionDataProvider: ExecutionDataProvider,
    private blockNumber: L2BlockNumber = 'latest',
    private log = createLogger('pxe:kernel_oracle'),
  ) {}

  public async getContractAddressPreimage(address: AztecAddress) {
    const instance = await this.contractDataProvider.getContractInstance(address);
    if (!instance) {
      throw new Error(`Contract instance not found when getting address preimage. Contract address: ${address}.`);
    }
    return {
      saltedInitializationHash: await computeSaltedInitializationHash(instance),
      ...instance,
    };
  }

  public async getContractClassIdPreimage(contractClassId: Fr) {
    const t_total_start = Date.now();
    perfLog.log(
      `\n[Perf][PrivateKernelOracleImpl][getContractClassIdPreimage] ======== Starting for classId: ${contractClassId} ========`,
    );

    const t_get_class_start = Date.now();
    perfLog.log(`[Perf][PrivateKernelOracleImpl][getContractClassIdPreimage] About to call getContractClass...`);
    const contractClass = await this.contractDataProvider.getContractClass(contractClassId);
    const t_get_class_end = Date.now();
    perfLog.log(`[Perf][PrivateKernelOracleImpl][getContractClassIdPreimage] Returned from getContractClass`);
    perfLog.log(
      `[Perf][PrivateKernelOracleImpl][getContractClassIdPreimage] getContractClass: ${
        t_get_class_end - t_get_class_start
      }ms`,
    );

    if (!contractClass) {
      throw new Error(`Contract class not found when getting class id preimage. Class id: ${contractClassId}.`);
    }

    const t_compute_start = Date.now();
    const result = computeContractClassIdPreimage(contractClass);
    const t_compute_end = Date.now();
    perfLog.log(
      `[Perf][PrivateKernelOracleImpl][getContractClassIdPreimage] computeContractClassIdPreimage: ${
        t_compute_end - t_compute_start
      }ms`,
    );

    const t_total_end = Date.now();
    perfLog.log(
      `[Perf][PrivateKernelOracleImpl][getContractClassIdPreimage] TOTAL: ${t_total_end - t_total_start}ms\n`,
    );

    return result;
  }

  public async getFunctionMembershipWitness(contractClassId: Fr, selector: FunctionSelector) {
    const t_total_start = Date.now();
    perfLog.log(
      `\n[Perf][PrivateKernelOracleImpl][getFunctionMembershipWitness] ======== Starting for classId: ${contractClassId} ========`,
    );

    const membershipWitness = await this.contractDataProvider.getFunctionMembershipWitness(contractClassId, selector);
    if (!membershipWitness) {
      throw new Error(
        `Membership witness not found for contract class id ${contractClassId} and selector ${selector}.`,
      );
    }

    const t_total_end = Date.now();
    perfLog.log(
      `[Perf][PrivateKernelOracleImpl][getFunctionMembershipWitness] TOTAL: ${t_total_end - t_total_start}ms\n`,
    );

    return membershipWitness;
  }

  public getVkMembershipWitness(vk: VerificationKeyAsFields) {
    const leafIndex = getVKIndex(vk);
    return Promise.resolve(new MembershipWitness(VK_TREE_HEIGHT, BigInt(leafIndex), getVKSiblingPath(leafIndex)));
  }

  async getNoteHashMembershipWitness(leafIndex: bigint): Promise<MembershipWitness<typeof NOTE_HASH_TREE_HEIGHT>> {
    const path = await this.node.getNoteHashSiblingPath(this.blockNumber, leafIndex);
    return new MembershipWitness<typeof NOTE_HASH_TREE_HEIGHT>(
      path.pathSize,
      leafIndex,
      path.toFields() as Tuple<Fr, typeof NOTE_HASH_TREE_HEIGHT>,
    );
  }

  getNullifierMembershipWitness(nullifier: Fr): Promise<NullifierMembershipWitness | undefined> {
    return this.node.getNullifierMembershipWitness(this.blockNumber, nullifier);
  }

  async getNoteHashTreeRoot(): Promise<Fr> {
    const header = await this.node.getBlockHeader(this.blockNumber);
    if (!header) {
      throw new Error(`No block header found for block number ${this.blockNumber}`);
    }
    return header.state.partial.noteHashTree.root;
  }

  public getMasterSecretKey(masterPublicKey: Point): Promise<GrumpkinScalar> {
    return this.keyStore.getMasterSecretKey(masterPublicKey);
  }

  public getDebugFunctionName(contractAddress: AztecAddress, selector: FunctionSelector): Promise<string> {
    return this.contractDataProvider.getDebugFunctionName(contractAddress, selector);
  }

  public async getUpdatedClassIdHints(contractAddress: AztecAddress): Promise<UpdatedClassIdHints> {
    const t_total_start = Date.now();
    perfLog.log(`\n[Perf][getUpdatedClassIdHints] ======== Starting for: ${contractAddress} ========`);
    perfLog.log(`[StorageContext] 🔧 PHASE: getUpdatedClassIdHints (WITNESS GENERATION)`);
    perfLog.log(
      `[Cache][DEBUG] 🔧 WITNESS_GEN | Using executionDataProvider instance: ${
        (this.executionDataProvider as any).instanceId || 'NO_INSTANCE_ID'
      } | blockNumber=${this.blockNumber}`,
    );

    const t_get_slots_start = Date.now();
    const { delayedPublicMutableSlot, delayedPublicMutableHashSlot } =
      await DelayedPublicMutableValuesWithHash.getContractUpdateSlots(contractAddress);
    const t_get_slots_end = Date.now();
    perfLog.log(`[Perf][getUpdatedClassIdHints] getContractUpdateSlots: ${t_get_slots_end - t_get_slots_start}ms`);
    perfLog.log(
      `[StorageSlots] Base slot for contract ${contractAddress.toString().slice(0, 10)}...: ${delayedPublicMutableSlot
        .toString()
        .slice(0, 10)}...`,
    );

    const t_compute_slot_start = Date.now();
    const hashLeafSlot = await computePublicDataTreeLeafSlot(
      ProtocolContractAddress.ContractInstanceRegistry,
      delayedPublicMutableHashSlot,
    );
    const t_compute_slot_end = Date.now();
    perfLog.log(
      `[Perf][getUpdatedClassIdHints] computePublicDataTreeLeafSlot: ${t_compute_slot_end - t_compute_slot_start}ms`,
    );

    const t_witness_start = Date.now();
    const updatedClassIdWitness = await this.node.getPublicDataWitness(this.blockNumber, hashLeafSlot);
    const t_witness_end = Date.now();
    perfLog.log(`[Perf][getUpdatedClassIdHints] getPublicDataWitness (Node RPC): ${t_witness_end - t_witness_start}ms`);

    if (!updatedClassIdWitness) {
      throw new Error(`No public data tree witness found for ${hashLeafSlot}`);
    }

    const t_read_tree_start = Date.now();
    // Use executionDataProvider (with cache) instead of direct node calls
    // This enables cache hits from simulation phase!
    const readStorage = (storageSlot: Fr) =>
      this.executionDataProvider.getPublicStorageAt(
        this.blockNumber as number, // blockNumber is always a number in practice when called from PXE
        ProtocolContractAddress.ContractInstanceRegistry,
        storageSlot,
      );
    // Use parallel version for 3x speedup + cache hits
    const delayedPublicMutableValues = await readDelayedPublicMutableValuesParallel(
      delayedPublicMutableSlot,
      readStorage,
    );
    const t_read_tree_end = Date.now();
    perfLog.log(
      `[Perf][getUpdatedClassIdHints] readFromTree (3× getPublicStorageAt PARALLEL + CACHED): ${
        t_read_tree_end - t_read_tree_start
      }ms`,
    );

    const t_construct_start = Date.now();
    const result = new UpdatedClassIdHints(
      new MembershipWitness(
        PUBLIC_DATA_TREE_HEIGHT,
        updatedClassIdWitness.index,
        updatedClassIdWitness.siblingPath.toTuple(),
      ),
      updatedClassIdWitness.leafPreimage,
      delayedPublicMutableValues,
    );
    const t_construct_end = Date.now();
    perfLog.log(`[Perf][getUpdatedClassIdHints] construct result: ${t_construct_end - t_construct_start}ms`);

    const t_total_end = Date.now();
    perfLog.log(`[Perf][getUpdatedClassIdHints] TOTAL: ${t_total_end - t_total_start}ms\n`);

    return result;
  }
}
