import { PublicKeyRegistry } from "./PublicKeyRegistry.js";
import { Fr } from "@aztec/foundation/curves/bn254";
import { FieldLike } from "@aztec/aztec.js/abi";
export declare const JWT_NONCE_LEN = 64;
export declare const JWT_HEADER_MAX_LEN = 256;
export declare const JWT_PAYLOAD_JSON_MAX_LEN = 768;
export declare const JWT_PAYLOAD_MAX_LEN: number;
export declare const JWT_HEADER_AND_PAYLOAD_MAX_LEN: number;
export declare const EMAIL_LEN = 64;
export declare const LIMBS_LEN = 18;
export type EncodedJwtInput = {
    header_and_payload: (bigint | number)[];
    base64_decode_offset: bigint | number;
    signature_limbs: (bigint | number)[];
    public_key_e: bigint | number;
    public_key_limbs: (bigint | number)[];
    public_key_redc_limbs: (bigint | number)[];
    nonce_preimage: FieldLike;
};
export interface JwtInput {
    header_and_payload: {
        storage: number[];
        len: number;
    };
    /** Byte offset into header_and_payload where the payload base64url starts (index after the '.') */
    base64_decode_offset: number;
    signature_limbs: string[];
    public_key_e: string;
    public_key_limbs: string[];
    public_key_redc_limbs: string[];
    /** Random field element r such that poseidon2(r, address) equals the JWT nonce claim. */
    nonce_preimage: bigint;
}
/**
 * Converts a JwtInput from utils.ts to the test's JwtInput type.
 */
export declare function encodeJwtInput(input: JwtInput): EncodedJwtInput;
/**
 * Serialize JwtInput into the exact field array that Noir `JWTInput::deserialize([Field; N])` expects.
 *
 * Uses `encodeArguments` with a manually specified ABI type matching the Noir struct definition
 * (bounded vec storage+len, fixed arrays, u128 limbs, etc.).
 *
 * @throws Error if JWT input validation fails
 */
export declare function serializeJwtInputToFields(input: JwtInput): Fr[];
/**
 * ABI type definition for JWTInput struct.
 * Keep in sync with Noir jwt::verifyJwt::JWTInput.
 */
export declare const JWT_INPUT_ABI_TYPE: {
    readonly kind: "struct";
    readonly path: "jwt::verifyJwt::JWTInput";
    readonly fields: readonly [{
        readonly name: "header_and_payload";
        readonly type: {
            readonly kind: "struct";
            readonly path: "jwt::verifyJwt::BoundedVec_u8";
            readonly fields: readonly [{
                readonly name: "storage";
                readonly type: {
                    readonly kind: "array";
                    readonly length: number;
                    readonly type: {
                        readonly kind: "integer";
                        readonly sign: "unsigned";
                        readonly width: 8;
                    };
                };
            }, {
                readonly name: "len";
                readonly type: {
                    readonly kind: "integer";
                    readonly sign: "unsigned";
                    readonly width: 32;
                };
            }];
        };
    }, {
        readonly name: "base64_decode_offset";
        readonly type: {
            readonly kind: "integer";
            readonly sign: "unsigned";
            readonly width: 32;
        };
    }, {
        readonly name: "signature_limbs";
        readonly type: {
            readonly kind: "array";
            readonly length: 18;
            readonly type: {
                readonly kind: "integer";
                readonly sign: "unsigned";
                readonly width: 128;
            };
        };
    }, {
        readonly name: "public_key_e";
        readonly type: {
            readonly kind: "integer";
            readonly sign: "unsigned";
            readonly width: 128;
        };
    }, {
        readonly name: "public_key_limbs";
        readonly type: {
            readonly kind: "array";
            readonly length: 18;
            readonly type: {
                readonly kind: "integer";
                readonly sign: "unsigned";
                readonly width: 128;
            };
        };
    }, {
        readonly name: "public_key_redc_limbs";
        readonly type: {
            readonly kind: "array";
            readonly length: 18;
            readonly type: {
                readonly kind: "integer";
                readonly sign: "unsigned";
                readonly width: 128;
            };
        };
    }, {
        readonly name: "nonce_preimage";
        readonly type: {
            readonly kind: "field";
        };
    }];
};
/**
 * Compute the OAuth nonce string to pass to the provider before the auth redirect.
 * nonce = poseidon2(nonce_preimage, address).toString(10)
 *
 * @param nonce_preimage - Random field element r (generate once, store until JWT comes back)
 * @param address - The Aztec address that will call the contract
 */
export declare function computeNonce(nonce_preimage: bigint, address: bigint): string;
export type JwtProvider = "google" | "apple";
export declare function prepareJwtFromProvider(jwt: string, nonce_preimage: bigint, publicKeyRegistry: PublicKeyRegistry, provider: JwtProvider): Promise<{
    input: JwtInput;
    subHash: bigint;
    emailHash: bigint;
    email: string;
    jwk_id: `0x${string}`;
}>;
export declare function decodeJwt(jwt: string): {
    header: {
        kid: string;
    };
    payload: {
        sub: string;
        aud: string;
        iss: string;
        iat: number;
        email: string;
    };
};
export declare function decodeAppleJwt(jwt: string): {
    header: {
        kid: string;
    };
    payload: {
        sub: string;
        aud: string;
        iss: string;
        iat: number;
        email: string;
        exp: number;
        email_verified: boolean;
        auth_time: number;
    };
};
/**
 * Calculate c_hash from authorization code
 * c_hash = BASE64URL(leftmost_128_bits(SHA256(authorization_code)))
 */
export declare function calculateCHash(authorizationCode: string): string;
export declare function splitJwt(jwt: string): readonly [string, string, string];
export declare function toBoundedVec(arr: number[], maxLen: number): {
    storage: number[];
    len: number;
};
export declare function noirPackBytes(arr: number[]): bigint[];
export declare function blockNumberToNoirNonce(blockNumber: string | number | bigint): number[];
export declare function paddedByte32(bytes: Uint8Array): Uint8Array;
/**
 * Converts an email string into a fixed 64-byte Uint8Array.
 * Pads with zeros if shorter, truncates if longer.
 */
export declare function stringToFixedByteArray(string: string, length: number): Uint8Array;
export declare function bytesToFields(bytes: Uint8Array): bigint[];
export declare function processAud(aud: string): `0x${string}`;
export declare function emailToFixedByteArray(email: string): Uint8Array;
//# sourceMappingURL=utils.d.ts.map