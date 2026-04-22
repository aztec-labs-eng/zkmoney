import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { Logger } from "@aztec/foundation/log";
import { type Wallet } from "@aztec/aztec.js/wallet";
import { AztecNode } from "@aztec/aztec.js/node";
import { Contract, SendInteractionOptions } from "@aztec/aztec.js/contracts";
import { BaseAccount } from "@aztec/aztec.js/account";
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee";
import { ContractService, TokenContract } from "../../src/index.js";
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js";
import { PXE } from "@aztec/pxe/server";
import { Fr } from "@aztec/aztec.js/fields";
export interface TestSetupResult {
    node: AztecNode;
    pxe: PXE;
    wallet: ObsidionWalletTest;
    accounts: BaseAccount[];
    /** Secret keys corresponding to each account (same order as `accounts`). */
    secretKeys: Fr[];
    contractService: ContractService;
    /** Use this for direct contract.methods.foo() calls that aren't going through services */
    sponsoredFeePaymentMethod: SponsoredFeePaymentMethod;
}
export declare const setupTest: (simulatedSimulations?: boolean) => Promise<TestSetupResult>;
/**
 * Setup an additional PXE that shares the same node.
 * Useful for two-PXE testing scenarios (e.g., user PXE + admin PXE).
 *
 * @param node - The shared AztecNode from the primary setup
 * @param simulatedSimulations - Whether to enable simulated simulations
 * @param dataDirectory - Optional unique data directory (defaults to pxe-{timestamp})
 */
export declare const setupAdditionalPXE: (node: AztecNode, simulatedSimulations?: boolean, dataDirectory?: string) => Promise<{
    wallet: ObsidionWalletTest;
    accounts: BaseAccount[];
    /** Secret keys corresponding to each account (same order as `accounts`). */
    secretKeys: Fr[];
    /** Use this for direct contract.methods.foo() calls that aren't going through services */
    sponsoredFeePaymentMethod: SponsoredFeePaymentMethod;
}>;
export declare const compBigIntArrayAndBuffer: (bgArray: bigint[], buffer: Buffer) => boolean;
export declare function deployTestToken(adminWallet: ObsidionWalletTest, adminAddress: AztecAddress, minterAddress: AztecAddress, recipientAddress: AztecAddress, initialAdminBalance: bigint, logger?: Logger, name?: string, symbol?: string, decimals?: bigint, options?: SendInteractionOptions): Promise<{
    contract: TokenContract;
    instance: import("@aztec/aztec.js/contracts").ContractInstanceWithAddress;
    artifact: import("@aztec/stdlib/abi").ContractArtifact;
}>;
export declare function mintTokensToPrivate(token: Contract, minterWallet: Wallet, recipient: AztecAddress, amount: bigint, options: SendInteractionOptions): Promise<void>;
export declare function calculateTotalGates(profileResult: any): number;
//# sourceMappingURL=helper.d.ts.map