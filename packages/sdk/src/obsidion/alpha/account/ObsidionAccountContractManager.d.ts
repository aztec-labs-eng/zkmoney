import { CompleteAddress, ContractInstanceWithAddress } from "@aztec/stdlib/contract";
import { Fr } from "@aztec/aztec.js/fields";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { ContractArtifact } from "@aztec/stdlib/abi";
import { ContractName } from "@obsidion/contracts";
export declare const DEFAULT_ACCOUNT_SALT: Fr;
export interface AlphaContractManagerOptions {
    artifact: ContractArtifact;
    contractName: ContractName;
}
/**
 * Contract manager for ObsidionAccountAlpha.
 * Accepts an injected ContractArtifact and contractName, enabling the same
 * class to serve both production (WebAuthn) and test (K256) variants.
 * Uses ContractService for PXE registration.
 */
export declare class ObsidionAccountContractManager {
    private contractService;
    private contractRegistration;
    private instance;
    private completeAddress;
    private readonly secretKey;
    private readonly artifact;
    private readonly contractName;
    static create(secretKey: Fr, options: AlphaContractManagerOptions, register?: boolean): Promise<ObsidionAccountContractManager>;
    static createFromCompleteAddress(secretKey: Fr, completeAddress: CompleteAddress, options: AlphaContractManagerOptions, register?: boolean): Promise<ObsidionAccountContractManager>;
    private constructor();
    get address(): AztecAddress;
    getContractArtifact(): ContractArtifact;
    getContractInstance(): Promise<ContractInstanceWithAddress>;
    getCompleteAddress(): Promise<CompleteAddress>;
    ensureContractRegistered(): Promise<void>;
    getEncryptionSecret(): Promise<import("@aztec/aztec.js/fields").Fq>;
    private registerAccount;
}
//# sourceMappingURL=ObsidionAccountContractManager.d.ts.map