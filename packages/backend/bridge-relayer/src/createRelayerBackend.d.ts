/**
 * Reusable helper to bootstrap the relayer's PXE, admin account,
 * ContractService singleton and BridgeService instance.
 *
 * Used by:
 *   - app.ts (production server startup)
 *   - e2e tests that need a real BridgeService without copy-pasting setup code
 */
import { AztecAddress } from "@aztec/aztec.js/addresses";
import type { BaseAccount } from "@aztec/aztec.js/account";
import type { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee";
import type { Chain, Hex } from "viem";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
import { BridgeService } from "./BridgeService.js";
import { ContractService, Network } from "@obsidion/sdk";
import type { Address } from "viem/accounts";
import type { IRelayerStore } from "./db/IRelayerStore.js";
export interface RelayerBackendConfig {
    aztecNodeUrl: string;
    relayerPrivateKey?: Hex;
    l1RpcUrl: string;
    l1ChainId: bigint;
    l1Chain: Chain;
    portalAddress: Address;
    tokenAddress: Address;
    factoryAddress?: Address;
    l2BridgeAddress?: AztecAddress;
    l2TokenAddress?: AztecAddress;
    l2TimeoutSeconds?: number;
    network?: Network;
    dataDirectory?: string;
    /** Admin secret key — required. Derives the admin account deterministically. */
    adminSecretKey: string;
    /** Optional separate relayer secret key. If not provided, admin acts as relayer. */
    relayerSecretKey?: string;
    /** Override SponsoredFPC address (use custom FPC instead of Aztec Labs default) */
    sponsoredFpcAddress?: string;
    /** Block window size for historical event recovery (default 10, raise for paid RPC tiers) */
    logScanChunkBlocks?: number;
    /** Total blocks to look back when recovering historical events (default 100k) */
    logScanLookbackBlocks?: number;
}
export interface RelayerBackendResult {
    backend: ObsidionWalletBackend;
    adminAccount: BaseAccount;
    relayerAccount: BaseAccount;
    bridgeService: BridgeService;
    sponsoredFeePaymentMethod: SponsoredFeePaymentMethod;
    contractService: ContractService;
    store: IRelayerStore;
}
export declare function createRelayerBackend(config: RelayerBackendConfig, store: IRelayerStore): Promise<RelayerBackendResult>;
//# sourceMappingURL=createRelayerBackend.d.ts.map