import { z } from "zod";
/**
 * POST /sweep request body.
 *
 * Validates the seven parameters consumed by the sweep handler before they
 * reach the service layer. Extra fields are stripped by Zod's default
 * object parsing (strip mode).
 */
export declare const sweepRequestSchema: z.ZodObject<{
    /** CREATE2 salt used to derive the stealth deposit address */
    salt: z.ZodString;
    /** Recipient hash from the stealth deposit scheme */
    recipientHash: z.ZodString;
    /** L1 refund address for failed sweeps (Ethereum address) */
    refundAddress: z.ZodString;
    /** L2 Aztec recipient address as a string */
    recipient: z.ZodString;
    /** ECDH shared secret for stealth verification (0x-prefixed hex) */
    sharedSecret: z.ZodString;
    /** Stealth tag */
    stealthTag: z.ZodString;
    /** Deposit nonce — string parseable to bigint (default "0" if omitted) */
    nonce: z.ZodDefault<z.ZodOptional<z.ZodEffects<z.ZodString, string, string>>>;
}, "strip", z.ZodTypeAny, {
    nonce: string;
    recipientHash: string;
    recipient: string;
    sharedSecret: string;
    stealthTag: string;
    salt: string;
    refundAddress: string;
}, {
    recipientHash: string;
    recipient: string;
    sharedSecret: string;
    stealthTag: string;
    salt: string;
    refundAddress: string;
    nonce?: string | undefined;
}>;
/**
 * POST /withdraw request body.
 *
 * Validates the four parameters consumed by the withdraw handler.
 */
export declare const withdrawRequestSchema: z.ZodObject<{
    /** L2 block number containing the exit_to_l1_private tx (positive integer) */
    blockNumber: z.ZodNumber;
    /** Amount to withdraw — string parseable to bigint */
    amount: z.ZodEffects<z.ZodString, string, string>;
    /** L1 recipient address (Ethereum address) */
    recipient: z.ZodString;
    /** L2 claim transaction hash */
    l2TxHash: z.ZodString;
}, "strip", z.ZodTypeAny, {
    blockNumber: number;
    amount: string;
    recipient: string;
    l2TxHash: string;
}, {
    blockNumber: number;
    amount: string;
    recipient: string;
    l2TxHash: string;
}>;
export type SweepRequest = z.infer<typeof sweepRequestSchema>;
export type WithdrawRequest = z.infer<typeof withdrawRequestSchema>;
//# sourceMappingURL=schemas.d.ts.map