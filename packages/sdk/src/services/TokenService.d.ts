import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { Fr } from "@aztec/aztec.js/fields";
import { Account } from "@aztec/aztec.js/account";
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js";
import { ContractName, ObsidionTokenContract } from "@obsidion/contracts";
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js";
import { AuthWitness } from "@aztec/aztec.js/authorization";
export type Token = {
    address: string;
    name: string;
    symbol: string;
    decimals: number;
    logo?: string;
};
export declare class TokenService extends ServiceContractBase {
    account: Account;
    private tokenInfo?;
    private tokenContract?;
    private constructor();
    static create(wallet: ObsidionWallet, account: Account, tokenName?: ContractName, contractAddress?: AztecAddress): Promise<TokenService>;
    get tokenAddress(): AztecAddress;
    setAccount(account: Account): Promise<void>;
    private requireTokenAddress;
    private requireTokenContract;
    getBalance(userAccount?: Account): Promise<bigint>;
    fetchTokenInformation(): Promise<Token>;
    sendToken(recipient: AztecAddress, amount: string, options?: MethodOptions<{
        userAccount?: Account;
        useRawAmount?: boolean;
    }>): Promise<{
        txPromise: Promise<{
            txHash: string;
            receipt: unknown;
            amount: bigint;
            humanReadableAmount: string;
            recipient: `0x${string}`;
        }>;
        txHash: Promise<string>;
    }>;
    mintToken(recipient: AztecAddress, amount: string, options?: MethodOptions<{
        userAccount?: Account;
        useRawAmount?: boolean;
    }>): Promise<{
        txPromise: Promise<{
            txHash: string;
            receipt: unknown;
            amount: bigint;
            humanReadableAmount: string;
            recipient: `0x${string}`;
        }>;
        txHash: Promise<string>;
    }>;
    deployToken(name: string, symbol: string, decimals: number, options?: MethodOptions<{
        minter?: AztecAddress;
        deployerAccount?: Account;
    }>): Promise<ObsidionTokenContract>;
    parseAmount(amount: string | number): Promise<bigint>;
    formatAmount(amount: bigint | number): Promise<string>;
    private assertPositiveAmount;
    constructTransferCallAuthwit(amount: bigint, sender: AztecAddress, contractAddress: AztecAddress): Promise<AuthWitness>;
    /**
     * Construct an authwit for a caller to burn_private from a given address.
     * Used by TokenBridgeService for exit_to_l1_private (bridge calls burn_private on behalf of user).
     */
    constructBurnCallAuthwit(from: AztecAddress, amount: bigint, caller: AztecAddress, nonce: Fr): Promise<AuthWitness>;
}
//# sourceMappingURL=TokenService.d.ts.map