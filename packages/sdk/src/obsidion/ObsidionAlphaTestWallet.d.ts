import { ObsidionWallet } from "./ObsidionWallet.js";
import { ContractName } from "@obsidion/contracts";
import { type PXEConfig } from "@aztec/pxe/config";
import { PXE, PXECreationOptions } from "@aztec/pxe/client/lazy";
import { AztecNode } from "@aztec/aztec.js/node";
/**
 * Test wallet variant that uses the obsidionAccountAlphaTest contract
 * (ECDSA K256 signing instead of WebAuthn/passkeys).
 *
 * Use this for E2E testing where biometric prompts can't be automated.
 */
export declare class ObsidionAlphaTestWallet extends ObsidionWallet {
    protected getAccountContractName(): ContractName;
    static create(node: AztecNode, overridePXEConfig?: Partial<PXEConfig>, options?: PXECreationOptions): Promise<ObsidionAlphaTestWallet>;
    static createWithPXE(pxe: PXE, node: AztecNode): Promise<ObsidionAlphaTestWallet>;
}
//# sourceMappingURL=ObsidionAlphaTestWallet.d.ts.map