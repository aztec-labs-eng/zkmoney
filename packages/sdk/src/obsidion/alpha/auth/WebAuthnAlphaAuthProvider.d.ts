import { Fr } from "@aztec/aztec.js/fields";
import { AuthWitness } from "@aztec/stdlib/auth-witness";
import { AlphaAuthProvider } from "./AlphaAuthProvider.js";
export interface WebAuthnSignResult {
    signature: Uint8Array;
    authenticatorData: Uint8Array;
    clientDataJSON: Uint8Array;
}
/**
 * WebAuthn P-256 auth provider for alpha account (production).
 *
 * Witness layout:
 *   [0..31]:   pub_key_x (32 bytes)
 *   [32..63]:  pub_key_y (32 bytes)
 *   [64..127]: signature (64 bytes)
 *   [128..164]: authenticator_data (37 bytes)
 *   [165]:     client_data_json_len
 *   [166..421]: client_data_json (256 bytes max)
 */
export declare class WebAuthnAlphaAuthProvider implements AlphaAuthProvider {
    private pubkeyX;
    private pubkeyY;
    private signFn;
    constructor(pubkeyX: Buffer, pubkeyY: Buffer, signFn: (challenge: Buffer) => Promise<WebAuthnSignResult>);
    getPubkeys(): Promise<[Buffer, Buffer]>;
    createAuthWit(messageHash: Fr): Promise<AuthWitness>;
}
//# sourceMappingURL=WebAuthnAlphaAuthProvider.d.ts.map