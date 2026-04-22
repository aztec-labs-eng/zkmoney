import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { EthAddress } from "@aztec/aztec.js/addresses";
import { Account } from "@aztec/aztec.js/account";
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js";
import { ObsidionTokenBridgeContract } from "@obsidion/contracts";
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js";
import { TokenService } from "./TokenService.js";
export declare class TokenBridgeService extends ServiceContractBase {
    account: Account;
    private tokenService;
    private constructor();
    static create(wallet: ObsidionWallet, account: Account, tokenService: TokenService, relayerUrl?: string): Promise<TokenBridgeService>;
    setToken(tokenAddress: AztecAddress, options?: MethodOptions<{
        userAccount?: Account;
    }>): Promise<void>;
    dripToken(amount: string, options?: MethodOptions<{
        userAccount?: Account;
    }>): Promise<{
        txPromise: Promise<{
            txHash: string;
        }>;
        txHash: Promise<string>;
    }>;
    /**
     * Exit tokens from L2 private balance to L1.
     * Burns tokens on L2 and emits an L2→L1 message for withdrawal on L1.
     */
    exitToL1Private(l1Recipient: EthAddress, amount: string, options?: MethodOptions<{
        userAccount?: Account;
        useRawAmount?: boolean;
    }>): Promise<{
        txPromise: Promise<{
            txHash: string;
            amount: bigint;
            humanReadableAmount: string;
            l1Recipient: `0x${string}`;
            blockNumber: import("@aztec/aztec.js/fields").BlockNumber | undefined;
        }>;
        txHash: Promise<string>;
    }>;
    deployBridge(admin: AztecAddress, portal: EthAddress, l1ChainId: bigint, options?: MethodOptions<{
        deployerAccount?: Account;
    }>): Promise<ObsidionTokenBridgeContract>;
}
//# sourceMappingURL=TokenBridgeService.d.ts.map