import type { Account } from "@aztec/aztec.js/account";
import { type SendInteractionOptions } from "@aztec/aztec.js/contracts";
import { ContractService, EmailRegistryContract, ServiceContractBase } from "@obsidion/sdk";
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend";
export declare class EmailRegistryServer extends ServiceContractBase {
    networkId: string;
    constructor(wallet: ObsidionWalletBackend, admin: Account, networkId: string, contractService?: ContractService);
    getEmailRegistry(): Promise<EmailRegistryContract>;
    simulatePublicIsValidJwk(jwkId: bigint): Promise<boolean>;
    addJWK(jwkId: bigint, options?: SendInteractionOptions): Promise<void>;
    removeJWK(jwkId: bigint, options?: SendInteractionOptions): Promise<void>;
    addAudToContract(aud: string, options?: SendInteractionOptions): Promise<void>;
    removeAudFromContract(aud: string, options?: SendInteractionOptions): Promise<void>;
    deployEmailRegistry(options?: SendInteractionOptions): Promise<EmailRegistryContract>;
    deployEmailRegistryAndInitialize(aud: string, options?: SendInteractionOptions): Promise<EmailRegistryContract>;
    batchAddAudsAndJWKs(auds: string[], jwkIds: bigint[], options?: SendInteractionOptions): Promise<void>;
}
//# sourceMappingURL=EmailRegistryServer.d.ts.map