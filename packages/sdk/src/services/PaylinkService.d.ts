import { Account } from "@aztec/aztec.js/account";
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js";
import { MethodOptions, ServiceBase } from "./ServiceBase.js";
import { TokenService } from "./TokenService.js";
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { ContractService, ContractName } from "@obsidion/contracts";
import { Fr } from "@aztec/aztec.js/fields";
import { TxReceipt } from "@aztec/aztec.js/tx";
import { ContractBase, ContractFunctionInteraction } from "@aztec/aztec.js/contracts";
import { AuthWitness } from "@aztec/aztec.js/authorization";
import { ProvenTx } from "../obsidion/ProvenTx.js";
import { TxEffect, TxHash } from "@aztec/stdlib/tx";
import { CommitmentInput, ClaimInput } from "./paylink/types.js";
import { PaylinkStorageClient } from "./paylink/PaylinkStorageClient.js";
import { Capsule } from "@aztec/stdlib/tx";
import { FeePaymentMethod } from "@aztec/aztec.js/fee";
/**
 * Expected contract class IDs for each paylink flavor.
 * Computed from the hardcoded artifacts — any mismatch means an unsupported
 * or tampered contract is being instantiated.
 *
 * These must be updated whenever the paylink contracts are recompiled.
 */
export declare const EXPECTED_PAYLINK_CLASS_IDS: Partial<Record<ContractName, string>>;
export type PaylinkInitParams = {
    amount: bigint;
    hash: FieldLike;
    token: AztecAddress;
    from_claimable: bigint;
    until_claimable: bigint;
    registry_address?: AztecAddress;
};
export type PaylinkParams = {
    secret: Fr;
    initHash: Fr;
    txHash: string;
    paylinkType: string;
    amount: bigint;
    ciphertext: Fr[];
    commitment?: FieldLike;
};
export declare class PaylinkService extends ServiceBase {
    private sender;
    private tokenService;
    private contractService;
    private storageClient;
    private registryAddress?;
    txEffect?: TxEffect;
    constructor(wallet: ObsidionWallet, sender: Account, tokenService: TokenService, contractService: ContractService, registryAddress?: AztecAddress, paylinkStorageUrl?: string);
    /**
     * Compute commitment hash for a paylink based on its type
     * Delegates to the appropriate processor (email, name, twitter)
     * @param paylinkType - The type of paylink ("email", "zkp_name", "twitter")
     * @param input - Type-specific input (email string, {firstName, lastName}, username string)
     * @returns Promise resolving to the commitment hash as Fr
     *
     * @example
     * // Email
     * const emailHash = await service.computeCommitmentHash("email", "user@example.com")
     *
     * // Name
     * const nameHash = await service.computeCommitmentHash("zkp_name", { firstName: "Alice", lastName: "Smith" })
     *
     * // Twitter
     * const twitterHash = await service.computeCommitmentHash("twitter", "username")
     */
    computeCommitmentHash(paylinkType: ContractName, input: CommitmentInput): Promise<FieldLike>;
    /**
     * Get the contract name for a given paylink type
     * @param paylinkType - The type of paylink
     * @returns The contract name
     */
    getContractNameForType(paylinkType: ContractName): ContractName;
    /**
     * Get constructor arguments for a paylink contract
     * Different contract types have different constructor signatures
     * @param paylinkType - The type of paylink
     * @param args - The paylink initialization parameters
     * @returns Array of constructor arguments in the correct order
     */
    getConstructorArgs(paylinkType: ContractName, args: PaylinkInitParams): unknown[];
    /**
     * Prepare claim inputs for a given paylink type
     * @param paylinkType - The type of paylink
     * @param proof - The proof data
     * @returns Promise resolving to prepared claim inputs
     */
    prepareClaimInputs(paylinkType: ContractName, proof: ClaimInput): Promise<unknown>;
    /**
     * Get the appropriate claim service for a paylink type
     * @param paylinkType - The type of paylink
     * @returns The claim service instance
     */
    private getClaimService;
    /**
     * Claim a paylink by routing to the appropriate service based on type
     * Orchestrates the claim process by delegating to child services
     * @param paylinkType - The type of paylink ("email", "zkp_name", "twitter")
     * @param claimParams - Common claim parameters (secret, addresses, recipient)
     * @param proof - Type-specific proof data (JWT for email, zkPassport for name, zkTLS for twitter)
     * @returns Promise resolving to transaction result
     *
     * @example
     * // Email claim
     * await paylinkService.claimPaylink("email", {
     *   secret: "0x...",
     *   senderAddress: "0x...",
     *   initHash: "0x...",
     *   tokenAddress: "0x...",
     *   recipient: recipientAccount,
     * }, emailJwtProof)
     */
    claimPaylink(paylinkType: ContractName, claimParams: PaylinkParams, proof: ClaimInput, options?: MethodOptions): Promise<{
        txPromise: Promise<{
            txHash: string;
            receipt: TxReceipt;
        }>;
        txHash: Promise<string>;
    }>;
    reconstructPaylinkContractAndConsumeNote(paylinkType: ContractName, secret: Fr, initHash: Fr, ciphertext: Fr[], txHash: TxHash): Promise<ContractBase>;
    /**
     * Refund a paylink during the grace period, before the claim window opens (now < from_claimable)
     * Routes to the appropriate leaf service based on paylink type
     */
    refundPaylink(paylinkType: ContractName, secret: Fr, initHash: Fr, ciphertext: Fr[], txHash: TxHash, gracePeriod: boolean, options?: MethodOptions): Promise<{
        txPromise: Promise<{
            txHash: string;
        }>;
        txHash: Promise<string>;
    }>;
    createPaylinkContract(args: PaylinkInitParams, paylinkType: ContractName, options?: MethodOptions): Promise<PaylinkParams>;
    getContractInstance(escrowtype: ContractName, constructorArgs: unknown[], initializerName?: string): Promise<{
        instance: import("@aztec/stdlib/contract").ContractInstanceWithAddress;
        secret: Fr;
        artifact: ContractArtifact;
    }>;
    getContractAddress(paylinkType: ContractName, initHash: Fr, contractSecret: Fr): Promise<AztecAddress>;
    /**
     * Compute the OAuth nonce for a paylink claim.
     * This nonce is passed to the identity provider (Google/Apple) during sign-in
     * and must match what the Noir contract verifies.
     *
     * @param noncePreimage - Random bigint generated by the claimer
     * @param address - Claimer's Aztec address as bigint
     * @returns Decimal string of poseidon2Hash([noncePreimage, address])
     */
    static computeNonce(noncePreimage: bigint, address: bigint): string;
    /**
     * Check if a paylink has been claimed by looking for its nullifier in the tree.
     *
     * The paylink contract's `_get_note` pushes a custom nullifier:
     *   Poseidon2::hash([contract_address, storage_slot], 2)
     * using noir stdlib's Poseidon2 (IV = message_size * 2^64).
     *
     * The kernel then siloes it: siloNullifier(contract_address, inner_nullifier).
     *
     * IMPORTANT: noir stdlib's Poseidon2::hash differs from aztec's poseidon2HashWithSeparator.
     * Must use @zkpassport/poseidon2 (matches noir stdlib) for the inner nullifier.
     *
     * The storage_slot for `paylink_email_note` (first field in Storage) is 1.
     */
    private static readonly PAYLINK_NOTE_STORAGE_SLOT;
    isPaylinkClaimed(paylinkType: ContractName, initHash: Fr, contractSecret: Fr): Promise<boolean>;
    consumeNote(escrowContract: ContractBase, ciphertext: Fr[], txHash: TxHash): Promise<void>;
    proveAndExtractCiphertext(interaction: ContractFunctionInteraction, authWitness: AuthWitness, capsules?: Capsule[], contractAddress?: AztecAddress, feePaymentMethod?: FeePaymentMethod): Promise<{
        provenTx: ProvenTx;
        ciphertext: Fr[];
    }>;
    /**
     * Generate a payment link with encryption and backend storage
     * @param params - Paylink parameters to encode
     * @returns Promise resolving to the payment link URL
     */
    generatePaymentLink(params: PaylinkParams): Promise<string>;
    /**
     * Parse and decrypt a payment link URL
     * @param url - The payment link URL
     * @param storageClient - Optional storage client (for testing)
     * @returns Promise resolving to the decrypted paylink params
     */
    static parsePaylinkUrl(url: string, storageClient?: PaylinkStorageClient): Promise<PaylinkParams>;
    /**
     * Encrypt paylink data using AES-128-CBC
     * @param data - Data to encrypt (will be JSON stringified)
     * @param aesKey - 16-byte AES key
     * @returns Encrypted data as Buffer
     */
    private static encryptPaylinkData;
    /**
     * Decrypt paylink data using AES-128-CBC
     * @param encryptedData - Encrypted data (IV prepended)
     * @param aesKey - 16-byte AES key
     * @returns Decrypted paylink params
     */
    private static decryptPaylinkData;
    /**
     * Register a paylink contract instance using initHash and classID.
     * This works for both deployed and non-deployed contracts.
     */
    private registerPaylinkContract;
}
//# sourceMappingURL=PaylinkService.d.ts.map