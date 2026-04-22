import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { ContractArtifact } from "@aztec/stdlib/abi";
import { ContractInstanceWithAddress } from "@aztec/stdlib/contract";
import { FPCPaymentType, ContractService } from "@obsidion/sdk";
import { Fr } from "@aztec/aztec.js/fields";
import { SendInteractionOptions } from "@aztec/aztec.js/contracts";
import { type FeePaymentMethod } from "@aztec/aztec.js/fee";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
/**
 * Registered FPC contract details
 */
export interface RegisteredFPC {
    /** FPC contract address */
    address: AztecAddress;
    /** Asset (token) this FPC accepts */
    assetAddress: AztecAddress;
    /** Payment type */
    paymentType: FPCPaymentType;
    /** Contract instance */
    instance: ContractInstanceWithAddress;
    /** Contract artifact */
    artifact: ContractArtifact;
}
/**
 * Deployer for Fee Payment Contracts (FPCs)
 * Handles deployment, registration, and lookup of FPC contracts
 *
 * This class is intended for backend/admin use only.
 * Client apps should use ObsidionWallet.createSponsoredFeePaymentMethod() or
 * ObsidionWallet.createFeePaymentMethod() instead.
 */
export declare class FPCDeployer {
    private wallet;
    private contractService?;
    private sponsoredFPCAddress;
    constructor(wallet: ObsidionWalletBackend, contractService?: ContractService | undefined);
    /**
     * Deploy a new FPC contract
     *
     * @param assetAddress - The asset (token) this FPC accepts for fee payments
     * @param deployerAddress - The owner/deployer of the FPC contract
     * @param paymentType - Payment type identifier (e.g., USDC, EURC), used for easy classification
     * @param deployOptions - Optional deployment options
     * @returns Deployed FPC contract details
     */
    deployFPC(assetAddress: AztecAddress, deployerAddress: AztecAddress, paymentType: FPCPaymentType, deployOptions?: SendInteractionOptions): Promise<RegisteredFPC>;
    /**
     * Get full FPC details by payment type
     * Fetches address from ContractService, then loads instance and artifact
     *
     * @param paymentType - Payment type identifier
     * @param sender - this is simulated, just for the sake of it :()
     * @returns Complete FPC details or undefined if not found
     */
    getFPC(paymentType: FPCPaymentType, sender: AztecAddress): Promise<RegisteredFPC | undefined>;
    /**
     * Get the asset address accepted by an FPC
     *
     * @param paymentType - Payment type identifier
     * @returns Asset address or undefined if FPC not found
     */
    getAssetAddress(paymentType: FPCPaymentType, sender: AztecAddress): Promise<AztecAddress | undefined>;
    /**
     * Deploy a Sponsored FPC contract
     * This FPC pays fees in fee juice without requiring user payment
     *
     * @param deployerAddress - Address deploying the contract
     * @param deployOptions - Optional deployment options
     * @returns Deployed Sponsored FPC contract details
     */
    deploySponsoredFPC(deployerAddress: AztecAddress, deployOptions?: SendInteractionOptions): Promise<RegisteredFPC>;
    getSponsoredFPCAddress(): Promise<AztecAddress>;
    /**
     * Deploy a FPCMultiAsset contract
     *
     * This FPC accepts per-quote asset selection with Schnorr signature verification.
     * The operator signs quotes binding (asset, amounts, expiry, user).
     *
     * @param operatorAddress - The operator who receives token payments
     * @param operatorPubkeyX - Operator's Grumpkin public key x coordinate
     * @param operatorPubkeyY - Operator's Grumpkin public key y coordinate
     * @param deployerAddress - Address deploying the contract
     * @param deployOptions - Optional deployment options
     * @returns Deployed FPC contract details
     */
    deployObsidionFPC(operatorAddress: AztecAddress, operatorPubkeyX: Fr, operatorPubkeyY: Fr, certChainVkeyHash: Fr, deployerAddress: AztecAddress, deployOptions?: SendInteractionOptions): Promise<RegisteredFPC>;
    /**
     * Register Aztec's existing Sponsored FPC and get its payment method.
     *
     * This is used for bootstrapping on testnet/mainnet where we need to use
     * Aztec's existing Sponsored FPC to pay for deploying our own contracts
     * (including our own Sponsored FPC).
     *
     * Will be removed once Aztec stops deploying Sponsored FPC.
     * Can't be usable in mainnet.
     *
     * @param overrideAddress - Explicit FPC address to register (typically testnet).
     * @param options.useTestnetArtifact - Force which artifact registerContract sees.
     *   Defaults to `true` when `overrideAddress` is set (testnet: the deployed
     *   instance's class id matches the repo-pinned artifact) and `false`
     *   otherwise (local sandbox: canonical `@aztec/noir-contracts.js` artifact).
     * @returns SponsoredFeePaymentMethod for Aztec's existing Sponsored FPC
     */
    registerAndGetExistingSponsoredFPC(overrideAddress?: string, options?: {
        useTestnetArtifact?: boolean;
    }): Promise<FeePaymentMethod>;
}
//# sourceMappingURL=FPCDeployer.d.ts.map