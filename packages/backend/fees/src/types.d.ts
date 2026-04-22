import { FPCPaymentType } from "@obsidion/sdk";
/**
 * FPC contract type identifiers
 */
export declare enum FPC {
    SPONSOR_FPC = "sponsorFPC",
    FPC_CONTRACT = "fpcContract"
}
/**
 * Request to deploy a new FPC contract
 */
export interface DeployFPCRequest {
    /** Token address this FPC will accept for fee payments */
    assetAddress: string;
    /** Payment type identifier (USDC, EURC, etc.) */
    paymentType: FPCPaymentType;
    /** Owner address of the FPC */
    ownerAddress: string;
}
/**
 * Response after deploying an FPC
 */
export interface DeployFPCResponse {
    /** Address of the deployed FPC */
    fpcAddress: string;
    /** Payment type */
    paymentType: FPCPaymentType;
    /** Asset address */
    assetAddress: string;
    /** Transaction hash */
    txHash: string;
}
/**
 * Request to bridge fee juice from L1 to L2
 */
export interface BridgeFeeJuiceRequest {
    /** L2 recipient address (usually an FPC address) */
    recipient: string;
    /** Amount of fee juice to bridge (in wei) */
    amount: string;
}
/**
 * Response containing claim secrets for bridged fee juice
 */
export interface BridgeFeeJuiceResponse {
    /** Amount that can be claimed on L2 */
    claimAmount: string;
    /** Secret needed to claim (hex string) */
    claimSecret: string;
    /** Message hash on L1 (hex string) */
    messageHash: string;
    /** Message leaf index */
    messageLeafIndex: string;
    /** L2 recipient address */
    recipient: string;
    /** Estimated time until claimable (seconds) */
    estimatedWaitTime: number;
}
/**
 * Request to get FPC address by payment type
 */
export interface GetFPCRequest {
    paymentType: FPCPaymentType;
}
/**
 * Response with FPC details
 */
export interface GetFPCResponse {
    fpcAddress: string | null;
    paymentType: FPCPaymentType;
    assetAddress?: string;
}
//# sourceMappingURL=types.d.ts.map