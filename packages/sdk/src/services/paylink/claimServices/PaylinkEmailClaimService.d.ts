import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js";
import { MethodOptions, ServiceBase } from "../../ServiceBase.js";
import type { ClaimService, ZkProofClaimInput } from "../types.js";
import { Account } from "@aztec/aztec.js/account";
import { TxReceipt } from "@aztec/aztec.js/tx";
import { ContractBase } from "@aztec/aztec.js/contracts";
export declare class PaylinkEmailClaimService extends ServiceBase implements ClaimService {
    private sender;
    constructor(wallet: ObsidionWallet, sender: Account);
    claimPayment(contractInstance: ContractBase, proof: ZkProofClaimInput, recipient: Account, options?: MethodOptions): Promise<{
        txPromise: Promise<{
            txHash: string;
            receipt: TxReceipt;
        }>;
        txHash: Promise<string>;
    }>;
}
//# sourceMappingURL=PaylinkEmailClaimService.d.ts.map