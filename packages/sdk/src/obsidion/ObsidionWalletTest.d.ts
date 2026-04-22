import { AccountManager, SendOptions } from "@aztec/aztec.js/wallet";
import { Account, type Salt } from "@aztec/aztec.js/account";
import { Fr, Fq } from "@aztec/aztec.js/fields";
import { ExecutionPayload, OffchainEffect, ProvingStats, Tx, TxHash, TxReceipt } from "@aztec/stdlib/tx";
import { FeePaymentOptions, ObsidionWallet } from "./ObsidionWallet.js";
import { AztecNode } from "@aztec/aztec.js/node";
import { NoWait, SendInteractionOptions, WaitOpts } from "@aztec/aztec.js/contracts";
import { PXE, PXEConfig, PXECreationOptions } from "@aztec/pxe/server";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import type { CompleteFeeOptionsConfig, FeeOptions } from "@aztec/wallet-sdk/base-wallet";
import { ContractArtifact } from "@aztec/stdlib/abi";
import { ContractName } from "@obsidion/contracts";
/**
 * Test-only wallet extension with unsafe utilities.
 *
 * WARNING: DO NOT USE IN PRODUCTION.
 *
 * This class extends ObsidionWallet with additional methods that are only
 * suitable for testing and development:
 * - createSchnorrAccount / createECDSAKAccount / createECDSARAccount: Create standard Aztec accounts
 * - proveTx: Prove transactions without sending (privacy risk)
 * - getNotes: Access internal note data (exposes contract internals)
 * - enableSimulatedSimulations: Toggle simulation mode
 */
export declare class ObsidionWalletTest extends ObsidionWallet {
    private simulatedSimulations;
    constructor(pxe: PXE, node: AztecNode);
    protected getAccountArtifact(): Promise<ContractArtifact>;
    protected getAccountContractName(): ContractName;
    setAccounts(accounts: Account[]): Promise<void>;
    static create(node: AztecNode, overridePXEConfig?: Partial<PXEConfig>, options?: PXECreationOptions): Promise<ObsidionWalletTest>;
    /**
     * Create a Schnorr account for testing purposes.
     * This creates a standard Aztec Schnorr account (not an Obsidion account).
     *
     * @param secret - The secret key for the account
     * @param salt - The salt for contract deployment
     * @param signingKey - Optional signing key (derived from secret if not provided)
     * @returns AccountManager for the created account
     */
    createSchnorrAccount(secret: Fr, salt: Salt, signingKey?: Fq): Promise<AccountManager>;
    /**
     * Create an ECDSA K256 (secp256k1) account for testing purposes.
     * This creates a standard Aztec ECDSA account (not an Obsidion account).
     *
     * @param secret - The secret key for the account
     * @param salt - The salt for contract deployment
     * @param signingKey - The ECDSA signing key buffer
     * @returns AccountManager for the created account
     */
    createECDSAKAccount(secret: Fr, salt: Salt, signingKey: Buffer): Promise<AccountManager>;
    /**
     * Create an ECDSA R256 (secp256r1) account for testing purposes.
     * This creates a standard Aztec ECDSA account (not an Obsidion account).
     *
     * @param secret - The secret key for the account
     * @param salt - The salt for contract deployment
     * @param signingKey - The ECDSA signing key buffer
     * @returns AccountManager for the created account
     */
    createECDSARAccount(secret: Fr, salt: Salt, signingKey: Buffer): Promise<AccountManager>;
    /**
     * Internal helper to create test accounts.
     */
    private createTestAccountInternal;
    /**
     * NOTE: Use aztec's SponsoredFeePaymentMethod by default.
     * Get the default send options for the wallet.
     * @param from - The address to send from
     * @returns The default send options
     */
    getDefaultSendOptions(from: AztecAddress, options?: FeePaymentOptions): Promise<SendInteractionOptions>;
    /**
     * Override completeFeeOptions to automatically inject sponsored fee payment
     * when no fee payment method is provided.
     *
     * This allows tests to call `contract.methods.foo().send({ from: address })`
     * without explicitly passing fee options - the sponsored fee will be used by default.
     */
    protected completeFeeOptions(config: CompleteFeeOptionsConfig): Promise<FeeOptions>;
    /**
     * Enable the "simulated simulation" path for simulateTx.
     * When enabled, simulations use TypeScript emulation instead of actual circuit execution.
     *
     * WARNING: Not cryptographically sound - only for testing speed.
     */
    enableSimulatedSimulations(): void;
    /**
     * Disable the "simulated simulation" path for simulateTx.
     */
    disableSimulatedSimulations(): void;
    /**
     * Check if simulated simulations are enabled.
     */
    isSimulatedSimulationsEnabled(): boolean;
    /**
     * Prove a transaction without sending it.
     *
     * WARNING: DO NOT USE IN PRODUCTION.
     * Proven transactions can be intercepted and tracked by malicious nodes.
     * This also makes it difficult for the wallet to track the interaction.
     *
     * @param exec - The execution payload to prove
     * @param opts - The options to configure the interaction
     * @returns A proven transaction ready to be sent
     */
    proveTx(exec: ExecutionPayload, opts: SendOptions): Promise<ProvenTx>;
    /**
     * Get notes based on the provided filter.
     *
     * WARNING: DO NOT USE IN PRODUCTION.
     * This exposes contract internal implementation details.
     * Use contract-specific getter functions instead (e.g., get_balance on Token contract).
     *
     * @param filter - The filter to apply to the notes
     * @returns The requested notes
     */
    /**
     * Stop the PXE service.
     * Useful for cleanup in tests.
     */
    stop(): Promise<void>;
}
export type ProvenTxSendOpts = {
    wait?: NoWait | WaitOpts;
};
export type ProvenTxSendReturn<T extends NoWait | WaitOpts | undefined> = T extends NoWait ? TxHash : TxReceipt;
/**
 * A proven transaction that can be sent to the network. Returned by the `prove` method of the test wallet
 */
export declare class ProvenTx extends Tx {
    private node;
    offchainEffects: OffchainEffect[];
    stats?: ProvingStats | undefined;
    constructor(node: AztecNode, tx: Tx, offchainEffects: OffchainEffect[], stats?: ProvingStats | undefined);
    send(options?: Omit<ProvenTxSendOpts, "wait">): Promise<TxReceipt>;
    send<W extends ProvenTxSendOpts["wait"]>(options: ProvenTxSendOpts & {
        wait: W;
    }): Promise<ProvenTxSendReturn<W>>;
    private contextualizeError;
}
//# sourceMappingURL=ObsidionWalletTest.d.ts.map