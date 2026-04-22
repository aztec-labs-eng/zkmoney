/**
 * StealthAddressService — wraps @obsidion/l1-bridge stealth + CREATE2 functions
 * to generate fresh stealth deposit addresses for each ENS resolution.
 */
import { generateStealthDeposit, generateDeterministicRefundAddress, computeSalt, computeDepositAddress, loadStealthDepositBytecode, } from "@obsidion/l1-bridge";
import { HDKey } from "@scure/bip32";
import { computeRegistrationMessageHash, verifyRegistrationSignature, validateSpendingPublicKey, } from "../utils/register.js";
export class StealthAddressService {
    bytecode;
    config;
    store;
    constructor(config, store) {
        this.config = config;
        this.store = store;
        this.bytecode = loadStealthDepositBytecode();
    }
    /**
     * Validates stealth registration when both spending public key and viewing key node are provided.
     */
    static validateStealthKeys(input, isTestMode) {
        const { normalizedTag, l2Address, spendingPublicKey, viewingKeyNodeXpriv, refundBasePublicKey, stealthSignature, } = input;
        if (!stealthSignature) {
            return {
                ok: false,
                status: 400,
                error: "stealthSignature required when providing stealth keys",
            };
        }
        const pubKeyResult = validateSpendingPublicKey(spendingPublicKey);
        if (!pubKeyResult.valid) {
            return { ok: false, status: 400, error: pubKeyResult.error };
        }
        if (!isTestMode) {
            const messageHash = computeRegistrationMessageHash(normalizedTag, spendingPublicKey, l2Address, viewingKeyNodeXpriv, refundBasePublicKey);
            const sigResult = verifyRegistrationSignature(stealthSignature, messageHash, spendingPublicKey);
            if (!sigResult.valid) {
                return {
                    ok: false,
                    status: 401,
                    error: `Invalid stealth signature: ${sigResult.error}`,
                };
            }
        }
        console.log(`[StealthAddressService] ✅ Stealth keys verified for ${normalizedTag}`);
        return { ok: true };
    }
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
    async generate(spendingPublicKey, l2Address, username, viewingKeyNodeXpriv, refundBasePublicKey) {
        const { AztecAddress } = await import("@aztec/aztec.js/addresses");
        const nonce = await this.store.nextNonce(username);
        // Deserialize viewing key node for deterministic ephemeral key derivation
        const viewingKeyNode = HDKey.fromExtendedKey(viewingKeyNodeXpriv);
        // Generate stealth deposit params (deterministic ephemeral key)
        const stealthParams = generateStealthDeposit(spendingPublicKey, AztecAddress.fromString(l2Address), nonce, this.config.portalAddress, this.config.l1ChainId, viewingKeyNode);
        // Derive per-deposit refund address via scalar indexing (base_pubkey * (nonce + 2))
        // Only the user (who holds the base private key) can spend from these addresses
        const refundAddress = generateDeterministicRefundAddress(refundBasePublicKey, nonce);
        // Compute CREATE2 salt and address
        const salt = computeSalt(stealthParams.recipientHash, refundAddress, this.config.tokenAddress);
        const depositAddress = computeDepositAddress(this.config.factoryAddress, salt, stealthParams.recipientHash, refundAddress, this.config.tokenAddress, this.config.portalAddress, this.bytecode);
        // Store for sweep poller
        await this.store.addAddress({
            depositAddress,
            salt,
            recipientHash: stealthParams.recipientHash,
            refundAddress,
            ephemeralPublicKey: stealthParams.ephemeralPublicKey,
            sharedSecret: `0x${stealthParams.sharedSecret.toString(16)}`,
            stealthTag: stealthParams.stealthTag,
            nonce: nonce.toString(),
            recipient: l2Address,
            username,
            status: "pending",
            createdAt: Date.now(),
        });
        // TODO: all we need to return here is the deposit address?
        return {
            depositAddress,
            salt,
            recipientHash: stealthParams.recipientHash,
            ephemeralPublicKey: stealthParams.ephemeralPublicKey,
            sharedSecret: stealthParams.sharedSecret,
            stealthTag: stealthParams.stealthTag,
            nonce,
        };
    }
}
//# sourceMappingURL=StealthAddressService.js.map