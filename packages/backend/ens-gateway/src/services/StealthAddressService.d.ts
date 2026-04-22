/**
 * StealthAddressService — wraps @obsidion/l1-bridge stealth + CREATE2 functions
 * to generate fresh stealth deposit addresses for each ENS resolution.
 */
import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js";
import type { GatewayConfig } from "../utils/config.js";
import type { Address, Hex } from "viem";
export type StealthKeysValidationResult = {
    ok: true;
} | {
    ok: false;
    status: 400 | 401;
    error: string;
};
export interface ValidateStealthKeysInput {
    normalizedTag: string;
    l2Address: string;
    spendingPublicKey: string;
    viewingKeyNodeXpriv: string;
    refundBasePublicKey: string | undefined;
    stealthSignature: string | undefined;
}
export interface GeneratedStealthAddress {
    depositAddress: Address;
    salt: Hex;
    recipientHash: Hex;
    ephemeralPublicKey: Hex;
    sharedSecret: bigint;
    stealthTag: Hex;
    nonce: bigint;
}
export declare class StealthAddressService {
    private bytecode;
    private config;
    private store;
    constructor(config: GatewayConfig, store: IStealthAddressStore);
    /**
     * Validates stealth registration when both spending public key and viewing key node are provided.
     */
    static validateStealthKeys(input: ValidateStealthKeysInput, isTestMode: boolean): StealthKeysValidationResult;
    /**
     * Generate a fresh stealth deposit address for a recipient.
     *
     * Uses deterministic ephemeral key derivation from the user's viewing key node.
     *
     * @param spendingPublicKey Recipient's compressed secp256k1 spending public key
     * @param l2Address Recipient's Aztec L2 address
     * @param username The ENS username this address is for
     * @param viewingKeyNodeXpriv HD extended private key for deterministic ephemeral keys
     * @returns Generated stealth address and all parameters needed for sweep
     */
    generate(spendingPublicKey: Hex, l2Address: string, username: string, viewingKeyNodeXpriv: string, refundBasePublicKey: Hex): Promise<GeneratedStealthAddress>;
}
//# sourceMappingURL=StealthAddressService.d.ts.map