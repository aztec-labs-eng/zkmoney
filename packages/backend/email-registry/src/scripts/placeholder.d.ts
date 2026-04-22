import type { Account } from "@aztec/aztec.js/account";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
import { ContractService } from "@obsidion/sdk";
interface Placeholder {
    wallet: ObsidionWalletBackend;
    adminAccount: Account;
    contractService: ContractService;
}
export declare function placeholder(): Promise<Placeholder>;
export {};
//# sourceMappingURL=placeholder.d.ts.map