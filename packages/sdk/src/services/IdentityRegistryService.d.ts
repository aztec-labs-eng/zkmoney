import { IdentityTransactionResult } from "../utils/index.js";
import { IdentityRegistryContract } from "@obsidion/contracts";
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js";
import { Account, BaseAccount } from "@aztec/aztec.js/account";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js";
import { CommittedInputs } from "@zkpassport/utils/dist/esm/index.js";
/**
 * ContractProofData describes the data structure required by the Aztec contract's
 * `verify_proof_with_type` function. This includes collections of vkeys, proofs,
 * vkey hashes, and public inputs, currently grouped as a–d. The structure can be
 * extended to support an arbitrary number of subproofs as needed.
 */
export interface ContractProofData {
    vkeys: {
        vkey_a: bigint[];
        vkey_b: bigint[];
        vkey_c: bigint[];
        vkey_d: bigint[];
    };
    proofs: {
        proof_a: bigint[];
        proof_b: bigint[];
        proof_c: bigint[];
        proof_d: bigint[];
    };
    vkey_hashes: {
        vkey_hash_a: bigint;
        vkey_hash_b: bigint;
        vkey_hash_c: bigint;
        vkey_hash_d: bigint;
    };
    public_inputs: {
        input_a: bigint[];
        input_b: bigint[];
        input_c: bigint[];
        input_d: bigint[];
    };
    committed_inputs?: CommittedInputs;
}
export declare class IdentityRegistryService extends ServiceContractBase {
    constructor(wallet: ObsidionWallet, deployer?: BaseAccount, identityRegistryAddress?: AztecAddress);
    getIdentityRegistryContract(): Promise<IdentityRegistryContract>;
    deployIdentityRegistry(): Promise<IdentityRegistryContract>;
    addZkID(account: Account, contractProofData: {
        vkey: bigint[];
        vkey_hash: bigint;
        proof: bigint[];
        public_inputs: bigint[];
    }, zk_id: bigint, options?: MethodOptions): Promise<IdentityTransactionResult>;
    removeZkIDWithProof(account: Account, contractProofData: {
        vkey: bigint[];
        vkey_hash: bigint;
        proof: bigint[];
        public_inputs: bigint[];
    }, zk_id: bigint, options?: MethodOptions): Promise<IdentityTransactionResult>;
    removeZkIDWithAddress(account: Account, options?: MethodOptions): Promise<IdentityTransactionResult>;
    getIsValidZkID(zk_id: bigint, account: Account): Promise<boolean>;
    getZkIDFromAddress(address: AztecAddress, account: Account): Promise<bigint>;
    getAddressFromZkID(zk_id: bigint, account: Account): Promise<AztecAddress>;
    getIsValidAddress(address: AztecAddress, account: Account): Promise<boolean>;
}
//# sourceMappingURL=IdentityRegistryService.d.ts.map