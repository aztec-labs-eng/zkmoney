// This is an MVP for a service that will be used for all the repeatable
// boilerplate code for all the different paylink types
import { ServiceBase } from "./ServiceBase.js";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { DEFAULT_CONTRACTS } from "@obsidion/contracts";
import { computeContractAddressFromInstance, getContractClassFromArtifact, getContractInstanceFromInstantiationParams, } from "@aztec/stdlib/contract";
import { Fr } from "@aztec/aztec.js/fields";
import { deriveKeys } from "@aztec/stdlib/keys";
import { Contract } from "@aztec/aztec.js/contracts";
import { GasSettings } from "@aztec/stdlib/gas";
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account";
import { ProvenTx } from "../obsidion/ProvenTx.js";
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants";
import { TxHash, mergeExecutionPayloads } from "@aztec/stdlib/tx";
import { MessageContext } from "@aztec/stdlib/logs";
import assert from "assert";
import { Aes128 } from "@aztec/foundation/crypto/aes128";
import { randomBytes } from "@aztec/foundation/crypto/random";
import { Buffer } from "buffer";
import { poseidon2Hash } from "@zkpassport/poseidon2";
import { siloNullifier } from "@aztec/stdlib/hash";
import { MerkleTreeId } from "@aztec/stdlib/trees";
import { PaylinkProcessorFactory } from "./paylink/PaylinkProcessorFactory.js";
import { PaylinkStorageClient } from "./paylink/PaylinkStorageClient.js";
import { hashAndTruncate } from "../utils/helper.js";
import { PaylinkDirectClaimService, PaylinkEmailClaimService, PaylinkTwitterClaimService, PaylinkZKPNameClaimService, } from "./index.js";
const DOMAIN = "https://claim.zk.money";
/** Convert standard base64 to base64url (RN Buffer polyfill doesn't support "base64url" encoding) */
function toBase64Url(b64) {
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
/** Convert base64url back to standard base64 (also accepts standard base64 as-is) */
function fromBase64Url(b64url) {
    let s = b64url.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4)
        s += "=";
    return s;
}
/**
 * Expected contract class IDs for each paylink flavor.
 * Computed from the hardcoded artifacts — any mismatch means an unsupported
 * or tampered contract is being instantiated.
 *
 * These must be updated whenever the paylink contracts are recompiled.
 */
export const EXPECTED_PAYLINK_CLASS_IDS = {
    paylinkEmail: "0x2c252d80a411b1bed2fb8793c27d44aa7a00d499a13e9cd0446e495a86cfd01c",
    paylinkTwitter: "0x19a39f9ed6760c228a90723c199ad39f453b73bdcf2d6a211381d1abdfded7f9",
    paylinkZKPName: "0x215b101231c306505eeadb07304f4622e49a35060a9fbeec71648c8a2a751931",
    paylinkDirect: "0x2cfa7f573e0fc37dc74e3c6363049f3be180103c4bfc2e9144c811ae98e6ce73",
};
export class PaylinkService extends ServiceBase {
    sender;
    tokenService;
    contractService; // could also just get it from the singleton
    storageClient;
    registryAddress; // For email and identity verification
    txEffect;
    constructor(wallet, sender, tokenService, contractService, registryAddress, paylinkStorageUrl) {
        super(wallet);
        this.sender = sender;
        this.tokenService = tokenService;
        this.contractService = contractService;
        this.registryAddress = registryAddress;
        this.storageClient = new PaylinkStorageClient(paylinkStorageUrl);
    }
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
    async computeCommitmentHash(paylinkType, input) {
        const processor = PaylinkProcessorFactory.create(paylinkType);
        return await processor.computeCommitmentHash(input);
    }
    /**
     * Get the contract name for a given paylink type
     * @param paylinkType - The type of paylink
     * @returns The contract name
     */
    getContractNameForType(paylinkType) {
        const processor = PaylinkProcessorFactory.create(paylinkType);
        return processor.getContractName();
    }
    /**
     * Get constructor arguments for a paylink contract
     * Different contract types have different constructor signatures
     * @param paylinkType - The type of paylink
     * @param args - The paylink initialization parameters
     * @returns Array of constructor arguments in the correct order
     */
    getConstructorArgs(paylinkType, args) {
        // TODO: we can probs do the same here for the other paylink types to make it cleaner.
        // with the paylink type as a key
        // Validate input parameters
        assert(typeof args.amount === "bigint", "amount must be a bigint");
        assert(args.amount > 0n, "amount must be greater than 0");
        assert(args.hash !== undefined && args.hash !== null, "hash must be provided");
        assert(args.token !== undefined && args.token !== null, "token must be provided");
        assert(typeof args.from_claimable === "bigint", "from_claimable must be a bigint");
        assert(args.from_claimable >= 0n, "from_claimable must be non-negative");
        assert(typeof args.until_claimable === "bigint", "until_claimable must be a bigint");
        assert(args.until_claimable >= 0n, "until_claimable must be non-negative");
        assert(args.until_claimable > args.from_claimable, "until_claimable must be greater than from_claimable");
        const processor = PaylinkProcessorFactory.create(paylinkType);
        return processor.getConstructorArgs(args);
    }
    // TODO: write tests for this
    /**
     * Prepare claim inputs for a given paylink type
     * @param paylinkType - The type of paylink
     * @param proof - The proof data
     * @returns Promise resolving to prepared claim inputs
     */
    async prepareClaimInputs(paylinkType, proof) {
        const processor = PaylinkProcessorFactory.create(paylinkType);
        return await processor.prepareClaimInputs(proof);
    }
    /**
     * Get the appropriate claim service for a paylink type
     * @param paylinkType - The type of paylink
     * @returns The claim service instance
     */
    getClaimService(paylinkType) {
        let service;
        switch (paylinkType) {
            case DEFAULT_CONTRACTS.paylinkEmail:
                if (!this.registryAddress) {
                    throw new Error("Registry address is required for email paylinks");
                }
                service = new PaylinkEmailClaimService(this.wallet, this.sender);
                break;
            case DEFAULT_CONTRACTS.paylinkZKPName:
                service = new PaylinkZKPNameClaimService(this.wallet, this.sender);
                break;
            case DEFAULT_CONTRACTS.paylinkTwitter:
                service = new PaylinkTwitterClaimService(this.wallet, this.sender);
                break;
            case DEFAULT_CONTRACTS.paylinkDirect:
                service = new PaylinkDirectClaimService(this.wallet, this.sender);
                break;
            default:
                throw new Error(`Unsupported paylink type: ${paylinkType}`);
        }
        this._profileDelegate = service;
        return service;
    }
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
    async claimPaylink(paylinkType, claimParams, proof, options) {
        const contractInstance = await this.reconstructPaylinkContractAndConsumeNote(paylinkType, claimParams.secret, claimParams.initHash, claimParams.ciphertext, new TxHash(Fr.fromString(claimParams.txHash)));
        // Prepare the proof data using the processor
        const preparedProof = await this.prepareClaimInputs(paylinkType, proof);
        // Get the appropriate service and call claimPayment
        const service = this.getClaimService(paylinkType);
        const result = await service.claimPayment(contractInstance, preparedProof, this.sender, options);
        return result;
    }
    async reconstructPaylinkContractAndConsumeNote(paylinkType, secret, initHash, ciphertext, txHash) {
        const isUnifiedContract = paylinkType === DEFAULT_CONTRACTS.paylinkEmail ||
            paylinkType === DEFAULT_CONTRACTS.paylinkTwitter ||
            paylinkType === DEFAULT_CONTRACTS.paylinkZKPName ||
            paylinkType === DEFAULT_CONTRACTS.paylinkDirect;
        const contractName = isUnifiedContract ? paylinkType : this.getContractNameForType(paylinkType);
        const artifact = await this.contractService.getArtifactForContract(contractName);
        // Register the contract to get its address (constant for all types)
        const contractAddress = await this.registerPaylinkContract(secret, initHash, artifact);
        // Create ContractBase instance for consuming the note
        const contractInstance = Contract.at(contractAddress, artifact, this.wallet);
        // Consume the note — required before claiming (OFFCHAIN delivery).
        if (ciphertext.length > 0) {
            await this.consumeNote(contractInstance, ciphertext, txHash);
        }
        return contractInstance;
    }
    /**
     * Refund a paylink during the grace period, before the claim window opens (now < from_claimable)
     * Routes to the appropriate leaf service based on paylink type
     */
    async refundPaylink(paylinkType, secret, initHash, ciphertext, txHash, gracePeriod, options) {
        const contractInstance = await this.reconstructPaylinkContractAndConsumeNote(paylinkType, secret, initHash, ciphertext, txHash);
        const initFn = async () => {
            let interaction;
            if (gracePeriod) {
                interaction = contractInstance.methods.refund_pre_claim();
            }
            else {
                interaction = contractInstance.methods.refund_post_claim();
            }
            return { interaction };
        };
        const sendOptions = await this.getSendOptions(this.sender.getAddress(), options);
        const buildResult = ({ txHash }) => ({ txHash: txHash });
        return this.sendAndWait(initFn, buildResult, {
            sendOptions: {
                ...sendOptions,
                from: this.sender.getAddress(),
                additionalScopes: [contractInstance.address],
            },
            profile: options?.profile,
        });
    }
    // TODO: this is going to take alot of work to clean up and not just be happy path
    async createPaylinkContract(args, paylinkType, options) {
        // For unified contracts (paylinkEmail), use the type directly as the contract name
        // and specify the initializer method name (deposit instead of constructor)
        const isUnifiedContract = paylinkType === DEFAULT_CONTRACTS.paylinkEmail ||
            paylinkType === DEFAULT_CONTRACTS.paylinkTwitter ||
            paylinkType === DEFAULT_CONTRACTS.paylinkZKPName ||
            paylinkType === DEFAULT_CONTRACTS.paylinkDirect;
        const escrowtype = isUnifiedContract ? paylinkType : this.getContractNameForType(paylinkType);
        const initializerName = isUnifiedContract ? "deposit" : undefined;
        // Use the processor to get the correctly-ordered constructor args for this paylink type
        const constructorArgs = this.getConstructorArgs(paylinkType, args);
        // create the contract instance using the processor-derived constructor args
        const { instance, secret, artifact } = await this.getContractInstance(escrowtype, constructorArgs, initializerName);
        // register the contract
        await this.wallet.registerContract(instance, artifact, secret);
        // create the auth witness for the token transfer inside deposit
        const authwit = await this.tokenService.constructTransferCallAuthwit(args.amount, this.sender.getAddress(), instance.address);
        const contract = Contract.at(instance.address, artifact, this.wallet);
        const interaction = isUnifiedContract
            ? contract.methods.deposit(...constructorArgs)
            : contract.methods.constructor(...constructorArgs);
        // Resolve fee payment method: use explicit option, or fall back to wallet's default
        let feePaymentMethod = options?.sendOptions?.fee?.paymentMethod;
        if (!feePaymentMethod) {
            const defaultOpts = await this.wallet.getDefaultSendOptions(this.sender.getAddress());
            feePaymentMethod = defaultOpts?.fee?.paymentMethod;
        }
        if (options?.profile) {
            await this.profileInteraction(interaction.with({ authWitnesses: [authwit] }), {
                from: this.sender.getAddress(),
                additionalScopes: [instance.address],
                ...(feePaymentMethod ? { fee: { paymentMethod: feePaymentMethod } } : {}),
            });
        }
        const { provenTx, ciphertext } = await this.proveAndExtractCiphertext(interaction, authwit, undefined, instance.address, feePaymentMethod);
        // send the transaction
        const sentTx = provenTx.send();
        // TODO: will have to do the good ole promise chain here
        const tx = await sentTx;
        const txHash = tx.txHash.toString();
        // TODO: how much of this is dealt with on the frontend?
        // we can just return the paylink params
        const paylinkParams = {
            secret: secret,
            initHash: instance.initializationHash,
            txHash: txHash, // TODO: this is the txHash of the constructor transaction
            paylinkType: paylinkType,
            amount: args.amount,
            ciphertext: ciphertext,
            commitment: args.hash,
        };
        return paylinkParams;
    }
    // For a paylink escrow contract, if we dont want to deploy the contract,
    // we are going to need to create the contract instance that we are going to register in
    // the pxe before sending the initialization transaction
    async getContractInstance(escrowtype, constructorArgs, initializerName) {
        const secret = Fr.random();
        const artifact = await this.contractService.getArtifactForContract(escrowtype);
        const instance = await getContractInstanceFromInstantiationParams(artifact, {
            constructorArgs,
            salt: new Fr(0n),
            publicKeys: (await deriveKeys(secret)).publicKeys,
            ...(initializerName ? { constructorArtifact: initializerName } : {}),
        });
        // Assert class ID matches expected value for supported paylink types
        const expectedClassId = EXPECTED_PAYLINK_CLASS_IDS[escrowtype];
        if (expectedClassId) {
            assert(instance.currentContractClassId.toString() === expectedClassId, `Unexpected class ID for ${escrowtype}: got ${instance.currentContractClassId.toString()}, expected ${expectedClassId}`);
        }
        return { instance, secret, artifact };
    }
    async getContractAddress(paylinkType, initHash, contractSecret) {
        const artifact = await this.contractService.getArtifactForContract(paylinkType);
        const classID = (await getContractClassFromArtifact(artifact)).id;
        const publicKeys = (await deriveKeys(contractSecret)).publicKeys;
        const preInstance = {
            currentContractClassId: classID,
            originalContractClassId: classID,
            initializationHash: initHash,
            publicKeys,
            salt: new Fr(0n),
            deployer: AztecAddress.ZERO,
            version: 1,
        };
        return computeContractAddressFromInstance(preInstance);
    }
    /**
     * Compute the OAuth nonce for a paylink claim.
     * This nonce is passed to the identity provider (Google/Apple) during sign-in
     * and must match what the Noir contract verifies.
     *
     * @param noncePreimage - Random bigint generated by the claimer
     * @param address - Claimer's Aztec address as bigint
     * @returns Decimal string of poseidon2Hash([noncePreimage, address])
     */
    static computeNonce(noncePreimage, address) {
        return poseidon2Hash([noncePreimage, address]).toString(10);
    }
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
    static PAYLINK_NOTE_STORAGE_SLOT = 1n;
    async isPaylinkClaimed(paylinkType, initHash, contractSecret) {
        const contractAddress = await this.getContractAddress(paylinkType, initHash, contractSecret);
        // Replicate the contract's custom nullifier: Poseidon2::hash([contract_address, storage_slot], 2)
        // Uses @zkpassport/poseidon2 which matches noir stdlib's Poseidon2::hash
        const innerNullifier = new Fr(poseidon2Hash([contractAddress.toBigInt(), PaylinkService.PAYLINK_NOTE_STORAGE_SLOT]));
        const siloedNullifier = await siloNullifier(contractAddress, innerNullifier);
        const [leafIndex] = await this.wallet.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [siloedNullifier]);
        return leafIndex?.data !== undefined; // true = claimed, false = available
    }
    async consumeNote(escrowContract, ciphertext, txHash) {
        const indexTxEffect = await this.wallet.node.getTxEffect(txHash);
        assert(indexTxEffect, "No tx effect data found");
        this.txEffect = indexTxEffect.data;
        const firstNullifier = this.txEffect.nullifiers[0];
        assert(firstNullifier, "TxEffect has no nullifiers");
        const messageContext = new MessageContext(this.txEffect.txHash, this.txEffect.noteHashes, firstNullifier);
        assert(escrowContract.methods, "Contract methods not available");
        await escrowContract.methods.process_message(ciphertext, messageContext.toNoirStruct()).simulate({ from: escrowContract.address });
    }
    async proveAndExtractCiphertext(interaction, authWitness, capsules, contractAddress, feePaymentMethod) {
        const executionPayload = await interaction.request({
            authWitnesses: [authWitness],
            ...(capsules ? { capsules } : {}),
        });
        // TODO: thought we made this part of the wallet?
        const gasSettings = GasSettings.fallback({
            maxFeesPerGas: await this.wallet.node.getCurrentMinFees(),
        });
        // If a feePaymentMethod is provided, merge its payload and use EXTERNAL
        let finalPayload = executionPayload;
        let feePaymentMethodOptions = AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE;
        if (feePaymentMethod) {
            const feePayload = await feePaymentMethod.getExecutionPayload();
            finalPayload = mergeExecutionPayloads([feePayload, executionPayload]);
            feePaymentMethodOptions = AccountFeePaymentMethodOptions.EXTERNAL;
        }
        const chainInfo = await this.wallet.getChainInfo();
        const txRequest = await this.sender.createTxExecutionRequest(finalPayload, gasSettings, chainInfo, {
            txNonce: Fr.random(),
            cancellable: false,
            feePaymentMethodOptions,
        });
        const txProvingResult = await this.wallet.pxe.proveTx(txRequest, [
            this.sender.getAddress(),
            contractAddress,
        ]);
        const provenTx = new ProvenTx(this.wallet.node, await txProvingResult.toTx(), txProvingResult.getOffchainEffects(), txProvingResult.stats);
        const ciphertext = provenTx.offchainEffects[0].data.slice(2, PRIVATE_LOG_CIPHERTEXT_LEN);
        return { provenTx, ciphertext };
    }
    /**
     * Generate a payment link with encryption and backend storage
     * @param params - Paylink parameters to encode
     * @returns Promise resolving to the payment link URL
     */
    async generatePaymentLink(params) {
        // Generate random 128-bit (16-byte) AES key
        const aesKey = randomBytes(16);
        // Encrypt paylink data
        const encryptedData = await PaylinkService.encryptPaylinkData(params, aesKey);
        // Hash encrypted data and truncate to 112 bits
        const hash = hashAndTruncate(encryptedData);
        // Send encrypted data to backend service
        await this.storageClient.storePaylink(hash, encryptedData.toString("base64"));
        // Encode hash and AES key for URL using base64url (no +, /, or padding =)
        // Manual conversion because RN Buffer polyfill doesn't support "base64url" encoding
        const hashEncoded = toBase64Url(Buffer.from(hash, "hex").toString("base64"));
        const keyEncoded = toBase64Url(aesKey.toString("base64"));
        // Return URL: claim.zk.money/{hash}#{aesKey}
        return `${DOMAIN}/${hashEncoded}#${keyEncoded}`;
    }
    // TODO: should this be static, the stuff returned would be super
    // useful to be in storage
    /**
     * Parse and decrypt a payment link URL
     * @param url - The payment link URL
     * @param storageClient - Optional storage client (for testing)
     * @returns Promise resolving to the decrypted paylink params
     */
    static async parsePaylinkUrl(url, storageClient) {
        console.log("[parsePaylinkUrl] input url:", url);
        // Parse URL to extract hash and AES key
        const urlObj = new URL(url);
        const pathParts = urlObj.pathname.split("/");
        const hashEncoded = pathParts[pathParts.length - 1];
        const keyEncoded = urlObj.hash.substring(1); // Remove '#' prefix
        if (!hashEncoded || !keyEncoded) {
            throw new Error("Invalid paylink URL format");
        }
        // Decode hash and AES key (support both base64url and standard base64 for backwards compat)
        const hashBuffer = Buffer.from(fromBase64Url(hashEncoded), "base64");
        const hash = hashBuffer.toString("hex");
        const aesKey = Buffer.from(fromBase64Url(keyEncoded), "base64");
        // Fetch encrypted data from backend
        const client = storageClient || new PaylinkStorageClient();
        const encryptedDataB64 = await client.fetchPaylink(hash);
        const encryptedData = Buffer.from(encryptedDataB64, "base64");
        // Verify hash matches
        const computedHash = hashAndTruncate(encryptedData);
        if (computedHash !== hash) {
            throw new Error("Hash verification failed - hash does not match the data received");
        }
        // Decrypt data using AES key from URL fragment
        const paylinkParams = await PaylinkService.decryptPaylinkData(encryptedData, aesKey);
        return paylinkParams;
    }
    /**
     * Encrypt paylink data using AES-128-CBC
     * @param data - Data to encrypt (will be JSON stringified)
     * @param aesKey - 16-byte AES key
     * @returns Encrypted data as Buffer
     */
    static async encryptPaylinkData(data, aesKey) {
        const aes = new Aes128();
        const iv = randomBytes(16); // 16 bytes for AES-128
        const plaintext = Buffer.from(JSON.stringify({
            secret: data.secret.toString(),
            initHash: data.initHash.toString(),
            txHash: data.txHash,
            paylinkType: data.paylinkType,
            amount: data.amount.toString(),
            ciphertext: data.ciphertext.map((fr) => fr.toString()),
            commitmentHash: data.commitment?.toString(),
        }));
        const encrypted = await aes.encryptBufferCBC(plaintext, iv, aesKey);
        // Prepend IV to encrypted data (needed for decryption)
        return Buffer.concat([iv, encrypted]);
    }
    /**
     * Decrypt paylink data using AES-128-CBC
     * @param encryptedData - Encrypted data (IV prepended)
     * @param aesKey - 16-byte AES key
     * @returns Decrypted paylink params
     */
    static async decryptPaylinkData(encryptedData, aesKey) {
        const aes = new Aes128();
        // Extract IV (first 16 bytes) and ciphertext
        // Wrap with Buffer.from() — Hermes subarray returns Uint8Array which bb-rn.js rejects
        const iv = Buffer.from(encryptedData.subarray(0, 16));
        const ciphertext = Buffer.from(encryptedData.subarray(16));
        const decrypted = await aes.decryptBufferCBC(ciphertext, iv, aesKey);
        const decryptedStr = Buffer.from(decrypted).toString("utf8");
        // AES-CBC decryption may include PKCS7 padding bytes — strip them
        const lastByte = decrypted[decrypted.length - 1];
        console.log("[decryptPaylinkData] last byte (potential padding):", lastByte);
        const data = JSON.parse(decryptedStr);
        return {
            secret: Fr.fromString(data.secret),
            initHash: Fr.fromString(data.initHash),
            txHash: data.txHash,
            paylinkType: data.paylinkType,
            amount: BigInt(data.amount),
            ciphertext: data.ciphertext
                ? data.ciphertext.map((frStr) => Fr.fromString(frStr))
                : [],
            commitment: data.commitmentHash ? Fr.fromString(data.commitmentHash) : undefined,
        };
    }
    /**
     * Register a paylink contract instance using initHash and classID.
     * This works for both deployed and non-deployed contracts.
     */
    async registerPaylinkContract(secret, initHash, artifact) {
        const publicKeys = (await deriveKeys(secret)).publicKeys;
        const classID = (await getContractClassFromArtifact(artifact)).id;
        const preInstance = {
            currentContractClassId: classID,
            originalContractClassId: classID,
            initializationHash: initHash,
            publicKeys: publicKeys,
            salt: new Fr(0n),
            deployer: AztecAddress.ZERO,
            version: 1,
        };
        const address = await computeContractAddressFromInstance(preInstance);
        const instance = { ...preInstance, address };
        await this.wallet.registerContract(instance, artifact, secret);
        return instance.address;
    }
}
//# sourceMappingURL=PaylinkService.js.map