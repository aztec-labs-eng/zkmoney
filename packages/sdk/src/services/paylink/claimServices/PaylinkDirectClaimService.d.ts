import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js";
import { MethodOptions, ServiceBase } from "../../ServiceBase.js";
import type { ClaimService, ClaimTransactionResult } from "../types.js";
import { Account } from "@aztec/aztec.js/account";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { ContractBase } from "@aztec/aztec.js/contracts";
/**
 * Claim service for direct paylinks — no proof needed.
 * Calls contract.methods.claim!() with zero arguments.
 */
export declare class PaylinkDirectClaimService extends ServiceBase implements ClaimService {
    private sender;
    contractAddress?: AztecAddress;
    constructor(wallet: ObsidionWallet, sender: Account);
    claimPayment(contractInstance: ContractBase, _proof: unknown, recipient: Account, options?: MethodOptions): Promise<ClaimTransactionResult>;
}
//# sourceMappingURL=PaylinkDirectClaimService.d.ts.map