import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js";
import { MethodOptions, ServiceBase } from "../../ServiceBase.js";
import type { ClaimService } from "../types.js";
import { Account } from "@aztec/aztec.js/account";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { ParsedHashingData } from "../../../twitter/att_verifier_parsing/src/types.js";
import { ContractBase } from "@aztec/aztec.js/contracts";
import { TxReceipt } from "@aztec/aztec.js/tx";
export interface PaylinkTwitterClaimTransactionResult {
    txPromise: Promise<{
        txHash: string;
        receipt: TxReceipt;
    }>;
    txHash: Promise<string>;
}
export declare class PaylinkTwitterClaimService extends ServiceBase implements ClaimService {
    private sender;
    contractAddress?: AztecAddress;
    constructor(wallet: ObsidionWallet, sender: Account);
    /**
     * Claim a payment using Twitter zkTLS attestation
     */
    claimPayment(contractInstance: ContractBase, attestation: ParsedHashingData, recipient: Account, options?: MethodOptions): Promise<PaylinkTwitterClaimTransactionResult>;
}
//# sourceMappingURL=PaylinkTwitterClaimService.d.ts.map