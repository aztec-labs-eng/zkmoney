/**
 * ENS Setup Utilities
 *
 * Helpers for deploying a minimal ENS registry at the canonical address
 * on a local anvil instance and configuring the name hierarchy.
 */
import { type PublicClient, type WalletClient, type Address } from "viem";
/** Canonical ENS Registry address (same on mainnet, goerli, sepolia, etc.) */
export declare const CANONICAL_ENS_ADDRESS: "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e";
/** ENS Registry ABI from @ensdomains/ens-contracts */
export declare const ENSRegistryAbi: ({
    inputs: never[];
    stateMutability: string;
    type: string;
    anonymous?: undefined;
    name?: undefined;
    outputs?: undefined;
} | {
    anonymous: boolean;
    inputs: {
        indexed: boolean;
        internalType: string;
        name: string;
        type: string;
    }[];
    name: string;
    type: string;
    stateMutability?: undefined;
    outputs?: undefined;
} | {
    inputs: {
        internalType: string;
        name: string;
        type: string;
    }[];
    name: string;
    outputs: {
        internalType: string;
        name: string;
        type: string;
    }[];
    stateMutability: string;
    type: string;
    anonymous?: undefined;
})[];
/**
 * Compute the storage slot for a Solidity mapping entry.
 *
 * For `mapping(bytes32 => Record)` at base slot `baseSlot`:
 *   slot = keccak256(abi.encode(key, baseSlot))
 *
 * A struct stored at that slot uses consecutive slots for each field:
 *   field 0 at slot, field 1 at slot+1, etc.
 */
export declare function computeMappingSlot(key: `0x${string}`, baseSlot: bigint): `0x${string}`;
/**
 * Deploy the ENS Registry at the canonical address using anvil_setCode/anvil_setStorageAt.
 *
 * 1. Deploy ENSRegistry to a temporary address
 * 2. Read its runtime bytecode
 * 3. Read the root owner storage slot
 * 4. Copy bytecode + storage to the canonical ENS address
 * 5. Verify the root owner is correct
 */
export declare function deployEnsRegistryAtCanonical(walletClient: WalletClient, publicClient: PublicClient): Promise<Address>;
/**
 * Set up the ENS name hierarchy: "" → "money" → "zk.money"
 * and assign the resolver to zk.money.
 */
export declare function setupNameHierarchy(walletClient: WalletClient, publicClient: PublicClient, resolverAddress: Address): Promise<void>;
//# sourceMappingURL=ens-utils.d.ts.map