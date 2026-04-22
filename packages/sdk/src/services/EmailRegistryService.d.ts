import { EmailRegistryContract } from "@obsidion/contracts";
import { JwtInput } from "../email/index.js";
import { EmailTransactionResult, EmailRemoveTransactionResult } from "../utils/index.js";
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js";
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js";
import { Account } from "@aztec/aztec.js/account";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { TxExecutionRequest } from "@aztec/stdlib/tx";
export declare class EmailRegistryService extends ServiceContractBase {
    private emailRegistryStoreClient;
    constructor(wallet: ObsidionWallet, backendUrl: string, networkId: string, emailRegistryAddress?: AztecAddress);
    getEmailRegistryContract(): Promise<EmailRegistryContract>;
    registerEmail(input: JwtInput, preEmailHash: bigint, subHash: bigint, account: Account, options?: MethodOptions<{
        emailTxRequest?: TxExecutionRequest;
    }>): Promise<EmailTransactionResult>;
    changeEmail(currentEmail: string, input: JwtInput, preEmailHash: bigint, subHash: bigint, account: Account, options?: MethodOptions): Promise<EmailTransactionResult>;
    removeEmail(email: string, account: Account, options?: MethodOptions): Promise<EmailRemoveTransactionResult>;
    removeEmailWithProof(input: JwtInput, account: Account, options?: MethodOptions): Promise<EmailRemoveTransactionResult>;
    /**
     * Check if a JWK id (Poseidon2 hash of the RSA public key modulus) is on
     * the EmailRegistry allowlist. Cached zkJWT proofs should be validated
     * against this before being reused to avoid on-chain reverts from
     * PaylinkEmail.claim's `assert_aud_and_jwk_id`.
     */
    isValidJwk(jwkId: string | bigint, account: Account): Promise<boolean>;
    /**
     * Check if an `aud` hash (Poseidon2 hash of the OAuth client id field) is
     * on the EmailRegistry allowlist. Counterpart of `isValidJwk` — both must
     * pass before a cached zkJWT proof may be reused.
     */
    isAudAllowed(audHash: string | bigint, account: Account): Promise<boolean>;
    getRegisteredAddress(email: string, account: Account): Promise<string | null>;
    checkEmailHash(email: string): Promise<boolean>;
    sendSubHashToBackend(preEmailHash: bigint, subHash: bigint): Promise<void>;
    private getEmailHash;
    decodeEmail(input: JwtInput): Promise<string>;
    private getPreEmailHash;
}
//# sourceMappingURL=EmailRegistryService.d.ts.map