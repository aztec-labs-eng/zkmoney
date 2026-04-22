import { Result } from "neverthrow";
type EscrowRecord = {
    contractAddress: string;
    txHash: string;
    timestamp: number;
};
export type EscrowStoreError = {
    code: "DATABASE_ERROR" | "NOT_FOUND" | "VALIDATION_ERROR" | "ALREADY_EXISTS";
    message: string;
    cause?: unknown;
};
declare class EscrowStore2 {
    static addEscrowRecord(contractAddress: string, txHash: string, networkId: string): Promise<Result<void, EscrowStoreError>>;
    static hasContractAddress(contractAddress: string, networkId: string): Promise<Result<boolean, EscrowStoreError>>;
    static getEscrowRecord(contractAddress: string, networkId: string): Promise<Result<EscrowRecord | undefined, EscrowStoreError>>;
}
export default EscrowStore2;
//# sourceMappingURL=escrowStore.d.ts.map