import { PaylinkZKPNameClaimTransactionResult } from "../../../utils/types.js";
import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js";
import { MethodOptions, ServiceBase } from "../../ServiceBase.js";
import type { ClaimService } from "../types.js";
import { Account } from "@aztec/aztec.js/account";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { OuterCircuitInputs } from "../../../identity/OuterCircuitInputsHelper.js";
import { ContractBase } from "@aztec/aztec.js/contracts";
export declare class PaylinkZKPNameClaimService extends ServiceBase implements ClaimService {
    private sender;
    contractAddress?: AztecAddress;
    constructor(wallet: ObsidionWallet, sender: Account);
    /**
     * Claim a payment using zkPassport name proof
     */
    claimPayment(contractInstance: ContractBase, proof: OuterCircuitInputs, recipient: Account, options?: MethodOptions): Promise<PaylinkZKPNameClaimTransactionResult>;
}
//# sourceMappingURL=PaylinkZKPNameClaimService.d.ts.map