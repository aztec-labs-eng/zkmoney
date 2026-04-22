// This will handle bringing FeeJuice from L1 to L2
import { Fr } from "@aztec/aztec.js/fields";
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum";
import { createLogger } from "@aztec/foundation/log";
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice";
import { createExtendedL1Client } from "@aztec/ethereum/client";
import { createEthereumChain } from "@aztec/ethereum/chain";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging";
import { retryUntil } from "@aztec/foundation/retry";
import { FeeJuicePaymentMethodWithClaim } from "@aztec/aztec.js/fee";
import { GasSettings } from "@aztec/stdlib/gas";
import { sendEmptyTxs } from "../../../sdk/src/utils/helper.js";
/**
 * Handler for bridging fee juice from L1 to L2
 * Simplifies the process of:
 * 1. Setting up L1 clients
 * 2. Bridging tokens from L1
 * 3. Waiting for L1->L2 messages
 * 4. Claiming on L2
 *
 * This class is intended for backend/admin use only.
 */
export class FeeJuiceBridgeHandler {
    wallet;
    l1Client;
    l1RpcUrl;
    chainId;
    portalManager;
    feeJuiceContract;
    logger;
    constructor(wallet, l1Client, l1RpcUrl, chainId) {
        this.wallet = wallet;
        this.l1Client = l1Client;
        this.l1RpcUrl = l1RpcUrl;
        this.chainId = chainId;
        this.logger = createLogger("FeeJuiceBridgeHandler");
    }
    /**
     * Create L1 client from mnemonic
     *
     * @param mnemonic - BIP39 mnemonic
     * @param addressIndex - HD wallet address index
     * @param l1RpcUrl - L1 RPC URL
     * @param chainId - L1 chain ID
     * @returns Extended L1 client
     *
     * @example
     * const l1Client = FeeJuiceBridgingService.createL1ClientFromMnemonic(
     *   "test test test test test test test test test test test junk",
     *   0,
     *   "http://localhost:8545",
     *   31337
     * )
     */
    static createL1ClientFromMnemonic(mnemonic, addressIndex, l1RpcUrl, chainId) {
        const hdAccount = mnemonicToAccount(mnemonic, { addressIndex });
        return createExtendedL1Client([l1RpcUrl], hdAccount, createEthereumChain([l1RpcUrl], chainId).chainInfo);
    }
    /**
     * Create L1 client from private key
     *
     * @param privateKey - Private key as hex string
     * @param l1RpcUrl - L1 RPC URL
     * @param chainId - L1 chain ID
     * @returns Extended L1 client
     */
    static createL1ClientFromPrivateKey(privateKey, l1RpcUrl, chainId) {
        const account = privateKeyToAccount(privateKey);
        return createExtendedL1Client([l1RpcUrl], account, createEthereumChain([l1RpcUrl], chainId).chainInfo);
    }
    /**
     * Initialize the portal manager and fee juice contract
     */
    async initialize() {
        if (!this.portalManager) {
            this.portalManager = await L1FeeJuicePortalManager.new(this.wallet.node, this.l1Client, this.logger);
        }
        if (!this.feeJuiceContract) {
            const feeJuiceAddress = (await this.wallet.node.getProtocolContractAddresses()).feeJuice;
            this.feeJuiceContract = FeeJuiceContract.at(feeJuiceAddress, this.wallet);
        }
    }
    /**
     * Get L1 fee juice balance for the L1 client's account
     *
     * @returns L1 fee juice balance
     */
    async getL1Balance() {
        await this.initialize();
        return await this.portalManager.getTokenManager().getL1TokenBalance(this.l1Client.account.address);
    }
    /**
     * Get the mintable amount of fee juice from L1 handler
     *
     * @returns Mintable amount
     */
    async getMintableAmount() {
        await this.initialize();
        return await this.portalManager.getTokenManager().getMintAmount();
    }
    /**
     * Mint fee juice on L1 for the L1 client's account
     * NOTE: The Aztec SDK's bridgeTokensPublic `mint` param is broken (commented out),
     * so we need to manually mint before bridging
     *
     * @returns void
     */
    async mintOnL1() {
        await this.initialize();
        this.logger.info(`Minting fee juice on L1 for ${this.l1Client.account.address}`);
        await this.portalManager.getTokenManager().mint(this.l1Client.account.address);
        const balance = await this.getL1Balance();
        this.logger.info(`L1 balance after mint: ${balance}`);
    }
    /**
     * Get L2 fee juice balance for an address
     *
     * @param address - L2 address to check
     * @param from - Address to simulate from (optional)
     * @returns L2 fee juice balance
     */
    async getL2Balance(address, from) {
        await this.initialize();
        const { result } = await this.feeJuiceContract.methods.balance_of_public(address).simulate({
            from: from || address,
        });
        return BigInt(result.toString());
    }
    /**
     * Bridge fee juice from L1 to L2 and return claim info
     * Does NOT automatically claim - use claim() or createFeePaymentMethodWithClaim()
     *
     * @param options - Bridge options
     * @returns Bridge result with claim info
     */
    async bridge(
    /** Amount of fee juice to bridge */
    amount, 
    /** L2 recipient address */
    recipient, 
    /** Whether to mint on L1 (true for local/testing) */
    mint, 
    /** Timeout for waiting for message (default: 120s) */
    timeoutSeconds = 120, 
    /** Account to use for bridging (if different from recipient) */
    account) {
        await this.initialize();
        this.logger.info(`Bridging ${amount} fee juice to ${recipient.toString()}`);
        // NOTE: The Aztec SDK's bridgeTokensPublic `mint` param is broken (commented out in v3.0.0-devnet.20251212),
        // cuz the code has bugs in minting which blocked us from bridging for testnet.
        // so we need to manually mint before bridging when mint=true
        if (mint) {
            const currentBalance = await this.getL1Balance();
            this.logger.info(`Current L1 balance: ${currentBalance}`);
            if (currentBalance < amount) {
                this.logger.info(`Insufficient L1 balance, minting fee juice...`);
                await this.mintOnL1();
            }
        }
        // Bridge tokens from L1 to L2
        // mint=true only for sandbox (pre-mints on L1 handler before bridging)
        // For testnet, L1 account must already hold fee juice tokens
        const shouldMint = mint ?? false;
        this.logger.info(`bridgeTokensPublic: recipient=${recipient.toString()}, amount=${amount}, mint=${shouldMint}`);
        // Check L1 balance before bridging
        const l1Balance = await this.getL1Balance();
        this.logger.info(`L1 fee juice balance: ${l1Balance}`);
        if (!shouldMint && l1Balance < amount) {
            this.logger.warn(`WARNING: L1 balance (${l1Balance}) < bridge amount (${amount}). Bridge will likely fail.`);
        }
        const result = await this.portalManager.bridgeTokensPublic(recipient, amount, shouldMint);
        this.logger.info(`Bridged tokens, waiting for L1->L2 message...`);
        // Wait for message to be ready (send empty txs to advance blocks if needed)
        // This is needed for local testing
        // do not need this on testnet/mainnet
        if (mint && account) {
            console.log("sending empty txs to advance blocks");
            await sendEmptyTxs(this.wallet, account, 2);
        }
        await waitForL1ToL2MessageReady(this.wallet.node, Fr.fromHexString(result.messageHash), {
            timeoutSeconds,
        });
        // Also wait for the message to be synced by the archiver
        // This is important on testnet where the PXE might not have synced the message yet
        this.logger.info(`Waiting for message ${result.messageHash} to be synced by archiver...`);
        const isSynced = async () => await this.wallet.node.isL1ToL2MessageSynced(Fr.fromHexString(result.messageHash));
        await retryUntil(isSynced, `L1 to L2 message ${result.messageHash} sync`, timeoutSeconds, 1);
        this.logger.info(`Message ${result.messageHash} synced by archiver`);
        // On testnet, wait for 2 more blocks for the message to become consumable
        // (there's a 1-2 block lag between when message is synced and when it's available)
        if (!mint) {
            const blockAtSync = await this.wallet.node.getBlockNumber();
            const targetBlock = blockAtSync + 2;
            this.logger.info(`Waiting for L2 block ${targetBlock} (current: ${blockAtSync})...`);
            await retryUntil(async () => (await this.wallet.node.getBlockNumber()) >= targetBlock, `L2 block ${targetBlock}`, timeoutSeconds, 2);
            this.logger.info(`Reached block ${await this.wallet.node.getBlockNumber()}`);
        }
        return {
            claimAmount: result.claimAmount,
            claimSecret: result.claimSecret,
            messageHash: result.messageHash,
            messageLeafIndex: result.messageLeafIndex,
        };
    }
    /**
     * Claim fee juice on L2 using claim info from bridge()
     *
     * @param bridgeResult - Result from bridge()
     * @param recipient - L2 recipient address
     * @param claimAddress - Account to use for claiming
     * @param noVerifyBalance - Whether to skip balance verification
     * @param feePaymentMethod - Optional fee payment method (for testnet, use existing Sponsored FPC)
     */
    async claim(bridgeResult, recipient, claimAddress, noVerifyBalance = false, feePaymentMethod) {
        await this.initialize();
        this.logger.info(`Claiming ${bridgeResult.claimAmount} fee juice for ${recipient.toString()}`);
        // Build send options
        const sendOptions = { from: claimAddress };
        // If fee payment method is provided, use it (for testnet with existing Sponsored FPC)
        if (feePaymentMethod) {
            const gasSettings = GasSettings.fallback({
                maxFeesPerGas: await this.wallet.node.getCurrentMinFees(),
            });
            sendOptions.fee = { paymentMethod: feePaymentMethod, gasSettings };
        }
        const { receipt } = await this.feeJuiceContract.methods.claim(recipient, bridgeResult.claimAmount, bridgeResult.claimSecret, bridgeResult.messageLeafIndex).send(sendOptions);
        this.logger.info(`Claimed fee juice: ${receipt.txHash.toString()}`);
        // Verify balance
        if (!noVerifyBalance) {
            const balance = await this.getL2Balance(recipient, claimAddress);
            this.logger.info(`New balance: ${balance}`);
        }
    }
    /**
     * Bridge and claim in one step
     *
     * @param amount - Amount of fee juice to bridge
     * @param recipient - L2 recipient address
     * @param claimAccount - Account address to use for claiming
     * @param mint - Whether to mint on L1 (true for local/testing)
     * @param timeoutSeconds - Timeout for waiting for message
     * @param account - Account to use for bridging and claiming (optional, testing)
     * @param feePaymentMethod - Optional fee payment method for claim tx (for testnet)
     * @returns Final L2 balance
     */
    async bridgeAndClaim(amount, recipient, claimAccount, mint, timeoutSeconds, account, feePaymentMethod) {
        const bridgeResult = await this.bridge(amount, recipient, mint, timeoutSeconds, account);
        await this.claim(bridgeResult, recipient, claimAccount, false, feePaymentMethod);
        return await this.getL2Balance(recipient, claimAccount);
    }
    /**
     * Create a fee payment method that includes the claim
     * This allows claiming fee juice as part of a deployment transaction
     *
     * @param options - Fee payment options with claim
     * @returns Send interaction options
     */
    async createFeePaymentMethodWithClaim(options) {
        const { sender, bridgeResult, gasSettings } = options;
        const gas = gasSettings ||
            GasSettings.fallback({
                maxFeesPerGas: (await this.wallet.node.getCurrentMinFees()).mul(1.5),
            });
        return {
            from: sender,
            fee: {
                paymentMethod: new FeeJuicePaymentMethodWithClaim(sender, {
                    claimAmount: bridgeResult.claimAmount,
                    claimSecret: bridgeResult.claimSecret,
                    messageLeafIndex: bridgeResult.messageLeafIndex,
                }),
                gasSettings: gas,
            },
        };
    }
    /**
     * Get the fee juice contract on L2
     *
     * @returns Fee juice contract
     */
    async getFeeJuiceContractL2() {
        await this.initialize();
        return FeeJuiceContract.at((await this.wallet.node.getProtocolContractAddresses()).feeJuice, this.wallet);
    }
}
//# sourceMappingURL=FeeJuiceBridgeHandler.js.map