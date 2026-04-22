import { Fr } from "@aztec/aztec.js/fields";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { FunctionCall } from "@aztec/stdlib/abi";
import { TxExecutionRequest } from "@aztec/stdlib/tx";
import { GasSettings } from "@aztec/stdlib/gas";
/**
 * Build a self-service recovery `TxExecutionRequest` for an initialized account.
 *
 * The entrypoint proves master secret key knowledge (via ovsk/tsk derivation)
 * and enables a new passkey. npk_m, ivpk_m, and partial_address are fetched
 * from the PXE oracle — no need to pass them.
 *
 * @param isSetup - If true, uses `recover_account_setup` (initializes the account).
 *   Use this when the account was never initialized (no prior transactions).
 */
export declare function buildRecoveryTxRequest(accountAddress: AztecAddress, secretKey: Fr, newPubKeyX: Uint8Array, newPubKeyY: Uint8Array, gasSettings: GasSettings, chainId: number, version: number, feePaymentMethodOptions?: number, feeSetupCall?: FunctionCall, isSetup?: boolean): Promise<TxExecutionRequest>;
/**
 * Build a self-service recovery `TxExecutionRequest` from raw secret key scalars.
 *
 * Use this when you already have derived ovsk/tsk (e.g., for testing with
 * intentionally wrong parameters).
 */
export declare function buildRecoveryTxRequestFromSecrets(accountAddress: AztecAddress, ovskHi: Fr, ovskLo: Fr, tskHi: Fr, tskLo: Fr, newPubKeyX: Uint8Array, newPubKeyY: Uint8Array, gasSettings: GasSettings, chainId: number, version: number, feePaymentMethodOptions?: number, feeSetupCall?: FunctionCall, isSetup?: boolean): Promise<TxExecutionRequest>;
//# sourceMappingURL=recovery.d.ts.map