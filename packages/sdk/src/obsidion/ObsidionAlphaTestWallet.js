import { ObsidionWallet } from "./ObsidionWallet.js";
import { DEFAULT_CONTRACTS } from "@obsidion/contracts";
import { getPXEConfig } from "@aztec/pxe/config";
import { createPXE as createPXELazy } from "@aztec/pxe/client/lazy";
/**
 * Test wallet variant that uses the obsidionAccountAlphaTest contract
 * (ECDSA K256 signing instead of WebAuthn/passkeys).
 *
 * Use this for E2E testing where biometric prompts can't be automated.
 */
export class ObsidionAlphaTestWallet extends ObsidionWallet {
    getAccountContractName() {
        return DEFAULT_CONTRACTS.obsidionAccountAlphaTest;
    }
    static async create(node, overridePXEConfig, options = { loggers: {} }) {
        const pxeConfig = Object.assign(getPXEConfig(), {
            proverEnabled: overridePXEConfig?.proverEnabled ?? false,
            ...overridePXEConfig,
        });
        const l1Contracts = await node.getL1ContractAddresses();
        const rollupAddress = l1Contracts.rollupAddress;
        pxeConfig.dataDirectory = `pxe-${rollupAddress}`;
        const pxe = await createPXELazy(node, pxeConfig, options);
        return new ObsidionAlphaTestWallet(pxe, node);
    }
    static async createWithPXE(pxe, node) {
        return new ObsidionAlphaTestWallet(pxe, node);
    }
}
//# sourceMappingURL=ObsidionAlphaTestWallet.js.map