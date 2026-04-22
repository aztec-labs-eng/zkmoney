/**
 * SigningService — ECDSA signing for CCIP-Read gateway responses.
 *
 * Signs responses so the on-chain resolver can verify them.
 * Signature covers: keccak256(resolverAddress || extraData || depositAddress || expires)
 * with EIP-191 prefix ("\x19Ethereum Signed Message:\n32").
 */
import type { GatewayConfig } from "../utils/config.js";
export declare class SigningService {
    private account;
    private resolverAddress;
    constructor(config: GatewayConfig);
    /** The signer's address — must match what's set on the on-chain resolver */
    get signerAddress(): `0x${string}`;
    /**
     * Sign a gateway response for resolveWithProof.
     *
     * @param extraData The original callData passed through from resolve()
     * @param depositAddress The stealth deposit address
     * @param expires Expiry timestamp (unix seconds)
     * @returns ECDSA signature (65 bytes, r || s || v)
     */
    sign(extraData: `0x${string}`, depositAddress: `0x${string}`, expires: bigint): Promise<`0x${string}`>;
}
//# sourceMappingURL=SigningService.d.ts.map