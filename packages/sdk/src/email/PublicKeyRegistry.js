import { decodeAppleJwt, decodeJwt } from "./utils.js";
import { Base64, Bytes } from "ox";
import { z } from "zod";
import { poseidon2Hash } from "@zkpassport/poseidon2";
import { bnToLimbStrArray, computeBarrettReductionParameter, splitInto120BitLimbs, } from "./BigNumParamGen.js";
export class PublicKeyRegistry {
    /**
     * Compute correct Barrett reduction parameter for 2048-bit RSA (35 limbs of 120 bits)
     * Matches the updated noir_rsa v0.10.0 implementation
     * Barrett parameter is 2*NUM_BITS + OVERFLOW_BITS long
     */
    computeBarrettRedcLimbs(modulus) {
        const NUM_BITS = 2048;
        // Compute Barrett reduction parameter
        const barrettParam = computeBarrettReductionParameter(modulus, NUM_BITS);
        const limbs = splitInto120BitLimbs(barrettParam, NUM_BITS);
        return limbs.map((limb) => "0x" + limb.toString(16));
    }
    // used in emailRegistry.ts
    async getPublicKeyByJwt(jwt) {
        const decoded = decodeJwt(jwt);
        const publicKeys = await this.getPublicKeys();
        // First find the key by kid
        const key = publicKeys.find((key) => key.kid === decoded.header.kid);
        if (!key) {
            throw new Error("Public key not found for jwt");
        }
        // Then derive the jwk_id from the key's n and e
        const jwk_id = await this.deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e));
        // Update the key with its jwk_id
        return {
            ...key,
            jwk_id,
        };
    }
    async getPublicKeyByAppleJwt(jwt) {
        const decoded = decodeAppleJwt(jwt);
        const publicKeys = await this.getApplePublicKeys();
        const key = publicKeys.find((key) => key.kid === decoded.header.kid);
        if (!key) {
            throw new Error("Apple public key not found for jwt");
        }
        const jwk_id = await this.deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e));
        return {
            ...key,
            jwk_id,
        };
    }
    // used in deployEmailRegistry.ts
    async deriveJwkId(n, e) {
        const publicKey = Bytes.toBigInt(n);
        const eBigInt = Bytes.toBigInt(e);
        const limbs = {
            public_key_limbs: bnToLimbStrArray(publicKey, 2048),
            public_key_redc_limbs: this.computeBarrettRedcLimbs(publicKey),
        };
        // Convert all limbs to bigints and concatenate with e
        const allLimbs = [
            ...limbs.public_key_limbs.map((x) => BigInt(x)),
            ...limbs.public_key_redc_limbs.map((x) => BigInt(x)),
            eBigInt,
        ];
        const hash = poseidon2Hash(allLimbs);
        return ("0x" + hash.toString(16).padStart(64, "0"));
    }
    async getPublicKeys() {
        const [google, apple] = await Promise.all([
            this.getGooglePublicKeys(),
            this.getApplePublicKeys(),
        ]);
        return [...google, ...apple];
    }
    async getGooglePublicKeys() {
        return this.getPublicKeysByUrl("https://www.googleapis.com/oauth2/v3/certs");
    }
    async getApplePublicKeys() {
        return this.getPublicKeysByUrl("https://appleid.apple.com/auth/keys");
    }
    async getPublicKeysByUrl(url) {
        const response = await fetch(url);
        const data = await response.json();
        const res = z
            .object({
            keys: z.array(z.object({
                kid: z.string(),
                n: z.string(),
                e: z.string(),
            })),
        })
            .parse(data);
        const keys = res.keys.map(async (key) => {
            const publicKey = Bytes.toBigInt(Base64.toBytes(key.n));
            const limbs = {
                public_key_limbs: bnToLimbStrArray(publicKey, 2048),
                public_key_redc_limbs: this.computeBarrettRedcLimbs(publicKey),
            };
            const jwk_id = await this.deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e));
            return {
                kid: key.kid,
                n: key.n,
                e: key.e,
                limbs,
                jwk_id,
            };
        });
        return await Promise.all(keys);
    }
}
//# sourceMappingURL=PublicKeyRegistry.js.map