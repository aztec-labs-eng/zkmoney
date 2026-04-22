import { AztecAddress } from '@aztec/aztec.js/addresses';
import { type AztecAddressLike, type ContractArtifact, type FieldLike, type OptionLike } from '@aztec/aztec.js/abi';
import { ContractBase, ContractFunctionInteraction, type ContractMethod, type ContractStorageLayout, DeployMethod } from '@aztec/aztec.js/contracts';
import { PublicKeys } from '@aztec/aztec.js/keys';
import type { Wallet } from '@aztec/aztec.js/wallet';
/**
 * Type-safe interface for contract ObsidionFPC;
 */
export declare class ObsidionFPCContract extends ContractBase {
    private constructor();
    /**
     * Creates a contract instance.
     * @param address - The deployed contract's address.
     * @param wallet - The wallet to use when interacting with the contract.
     * @returns A new Contract instance.
     */
    static at(address: AztecAddress, artifact: ContractArtifact, wallet: Wallet): ObsidionFPCContract;
    /**
     * Creates a tx to deploy a new instance of this contract.
     */
    static deploy(wallet: Wallet, artifact: ContractArtifact, operator: AztecAddressLike, operator_pubkey_x: FieldLike, operator_pubkey_y: FieldLike, cert_chain_vkey_hash: FieldLike): DeployMethod<ObsidionFPCContract>;
    /**
     * Creates a tx to deploy a new instance of this contract using the specified public keys hash to derive the address.
     */
    static deployWithPublicKeys(publicKeys: PublicKeys, wallet: Wallet, artifact: ContractArtifact, operator: AztecAddressLike, operator_pubkey_x: FieldLike, operator_pubkey_y: FieldLike, cert_chain_vkey_hash: FieldLike): DeployMethod<ObsidionFPCContract>;
    /**
     * Creates a tx to deploy a new instance of this contract using the specified constructor method.
     */
    static deployWithOpts<M extends keyof ObsidionFPCContract["methods"]>(opts: {
        publicKeys?: PublicKeys;
        method?: M;
        wallet: Wallet;
        artifact: ContractArtifact;
    }, ...args: Parameters<ObsidionFPCContract["methods"][M]>): DeployMethod<ObsidionFPCContract>;
    /**
     * Returns this contract's artifact.
     */
    static get artifact(): ContractArtifact;
    /**
     * Returns this contract's artifact with public bytecode.
     */
    static get artifactForPublic(): ContractArtifact;
    static get storage(): ContractStorageLayout<'config'>;
    /** Type-safe wrappers for the public methods exposed by the contract. */
    methods: {
        /** constructor(operator: struct, operator_pubkey_x: field, operator_pubkey_y: field, cert_chain_vkey_hash: field) */
        constructor: ((operator: AztecAddressLike, operator_pubkey_x: FieldLike, operator_pubkey_y: FieldLike, cert_chain_vkey_hash: FieldLike) => ContractFunctionInteraction) & Pick<ContractMethod, "selector">;
        /** fee_entrypoint_benchmark(max_fee: integer) */
        fee_entrypoint_benchmark: ((max_fee: (bigint | number)) => ContractFunctionInteraction) & Pick<ContractMethod, "selector">;
        /** fee_entrypoint_benchmark_teardown(max_fee: integer) */
        fee_entrypoint_benchmark_teardown: ((max_fee: (bigint | number)) => ContractFunctionInteraction) & Pick<ContractMethod, "selector">;
        /** fee_entrypoint_quote(accepted_asset: struct, authwit_nonce: field, fj_fee_amount: integer, aa_payment_amount: integer, valid_until: integer, quote_sig: array) */
        fee_entrypoint_quote: ((accepted_asset: AztecAddressLike, authwit_nonce: FieldLike, fj_fee_amount: (bigint | number), aa_payment_amount: (bigint | number), valid_until: (bigint | number), quote_sig: (bigint | number)[]) => ContractFunctionInteraction) & Pick<ContractMethod, "selector">;
        /** fee_entrypoint_sponsor(max_fee: integer, nonce: field, signature: array, date: integer, tx_index: integer, user_id_hash: field) */
        fee_entrypoint_sponsor: ((max_fee: (bigint | number), nonce: FieldLike, signature: (bigint | number)[], date: (bigint | number), tx_index: (bigint | number), user_id_hash: FieldLike) => ContractFunctionInteraction) & Pick<ContractMethod, "selector">;
        /** fee_entrypoint_sponsor_zk(max_fee: integer, nonce: field, cert_chain_vkey: array, cert_chain_proof: array, grumpkin_pk_x: field, grumpkin_pk_y: field, signature: array, date: integer, tx_index: integer, user_id_hash: field) */
        fee_entrypoint_sponsor_zk: ((max_fee: (bigint | number), nonce: FieldLike, cert_chain_vkey: FieldLike[], cert_chain_proof: FieldLike[], grumpkin_pk_x: FieldLike, grumpkin_pk_y: FieldLike, signature: (bigint | number)[], date: (bigint | number), tx_index: (bigint | number), user_id_hash: FieldLike) => ContractFunctionInteraction) & Pick<ContractMethod, "selector">;
        /** offchain_receive(messages: struct) */
        offchain_receive: ((messages: {
            ciphertext: FieldLike[];
            recipient: AztecAddressLike;
            tx_hash: OptionLike<FieldLike>;
            anchor_block_timestamp: (bigint | number);
        }[]) => ContractFunctionInteraction) & Pick<ContractMethod, "selector">;
        /** public_dispatch(selector: field) */
        public_dispatch: ((selector: FieldLike) => ContractFunctionInteraction) & Pick<ContractMethod, "selector">;
        /** sync_state(scope: struct) */
        sync_state: ((scope: AztecAddressLike) => ContractFunctionInteraction) & Pick<ContractMethod, "selector">;
    };
}
//# sourceMappingURL=ObsidionFPC.d.ts.map