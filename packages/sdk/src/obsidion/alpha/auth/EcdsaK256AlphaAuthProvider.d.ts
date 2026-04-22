import { Fr } from "@aztec/aztec.js/fields";
import { AuthWitness } from "@aztec/stdlib/auth-witness";
import { AlphaAuthProvider } from "./AlphaAuthProvider.js";
/**
 * ECDSA K256 auth provider for alpha account testing.
 *
 * Witness layout:
 *   [0..31]:  pub_key_x (32 bytes)
 *   [32..63]: pub_key_y (32 bytes)
 *   [64..127]: signature (64 bytes)
 */
export declare class EcdsaK256AlphaAuthProvider implements AlphaAuthProvider {
    private signingKey;
    constructor(signingKey: Buffer);
    getPubkeys(): Promise<[Buffer, Buffer]>;
    createAuthWit(messageHash: Fr): Promise<AuthWitness>;
}
//# sourceMappingURL=EcdsaK256AlphaAuthProvider.d.ts.map