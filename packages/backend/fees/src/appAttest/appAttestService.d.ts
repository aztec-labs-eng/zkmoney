import { AppAttestFeePaymentMethod } from "@obsidion/sdk";
import { ApprovalSigner } from "./approvalSigner.js";
import type { ApproveResponse } from "./types.js";
import { GasSettings } from "@aztec/stdlib/gas";
import { AztecAddress } from "@aztec/aztec.js/addresses";
/**
 * Orchestrator for App Attest transaction approval.
 */
export declare class AppAttestFPCService {
    private signer;
    constructor(signer: ApprovalSigner);
    /**
     * Approve a transaction for a user.
     *
     * Flow:
     * 1. Check rate limit
     * 2. Schnorr-sign the approval
     */
    approveTransaction(userIdHashHex: string, tpkMHashHex: string, date?: number): Promise<ApproveResponse>;
    /**
     * Convert an ApproveResponse into an AppAttestFeePaymentMethod.
     */
    approvalToPaymentMethod(approval: ApproveResponse, fpcAddress: AztecAddress, gasSettings: GasSettings): AppAttestFeePaymentMethod;
}
//# sourceMappingURL=appAttestService.d.ts.map