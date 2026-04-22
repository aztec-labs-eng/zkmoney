import { Contract } from "@aztec/aztec.js/contracts";
import { Fr } from "@aztec/aztec.js/fields";
import { readFieldCompressedString } from "@aztec/aztec.js/utils";
import { formatUnits, parseUnits } from "viem";
import { ServiceContractBase } from "./ServiceBase.js";
export class TokenService extends ServiceContractBase {
    account;
    tokenInfo;
    tokenContract;
    constructor(wallet, account, tokenName) {
        super(tokenName, wallet);
        this.account = account;
    }
    static async create(wallet, account, tokenName = "USDC", contractAddress) {
        const holderAccount = (await wallet.getAccounts()).some((acc) => acc.item.equals(account.getAddress()));
        if (!holderAccount) {
            throw new Error("Account not found in wallet");
        }
        const service = new TokenService(wallet, account, tokenName);
        await service.ensureContractsRegistered();
        if (contractAddress) {
            service.contractAddress = contractAddress;
        }
        else {
            // Try to resolve existing address
            try {
                const address = await service.getContractAddress();
                service.contractAddress = address;
            }
            catch {
                // Token not deployed yet — that's OK for deploy scenarios
            }
        }
        return service;
    }
    // ============================================================
    // PUBLIC LIFECYCLE / SETUP
    // ============================================================
    get tokenAddress() {
        if (!this.contractAddress) {
            throw new Error(`Token ${this.contractName} not deployed or address not set`);
        }
        return this.contractAddress;
    }
    async setAccount(account) {
        const holderAccount = (await this.wallet.getAccounts()).some((acc) => acc.item.equals(account.getAddress()));
        if (!holderAccount) {
            throw new Error("Account not found in wallet");
        }
        this.account = account;
    }
    requireTokenAddress() {
        if (!this.contractAddress) {
            throw new Error(`Token ${this.contractName} not deployed or address not set`);
        }
        return this.contractAddress;
    }
    async requireTokenContract() {
        if (!this.tokenContract) {
            const address = this.requireTokenAddress();
            const contract = await this.getContract(address);
            this.tokenContract = contract;
        }
        return this.tokenContract;
    }
    // ============================================================
    // PUBLIC QUERY OPERATIONS
    // ============================================================
    async getBalance(userAccount = this.account) {
        try {
            const tokenContract = await this.requireTokenContract();
            const simulationResult = await tokenContract.methods
                .balance_of_private(userAccount.getAddress())
                .simulate({
                from: userAccount.getAddress(),
            });
            return BigInt(simulationResult.result.toString());
        }
        catch (error) {
            throw new Error(`Failed to get private balance for ${this.requireTokenAddress()}: ${error}`);
        }
    }
    async fetchTokenInformation() {
        if (!this.wallet || !this.account) {
            throw new Error("PXE or Aztec Node or Obsidion Account not initialized");
        }
        if (this.tokenInfo) {
            return this.tokenInfo;
        }
        const address = this.requireTokenAddress();
        const tokenContract = await this.requireTokenContract();
        const [nameCall, symbolCall, decimalsCall] = await Promise.all([
            tokenContract.methods.name().getFunctionCall(),
            tokenContract.methods.symbol().getFunctionCall(),
            tokenContract.methods.decimals().getFunctionCall(),
        ]);
        const results = await this.wallet.simulatePublicCalls([nameCall, symbolCall, decimalsCall]);
        const tokenNameFr = results[0]?.[0];
        if (!tokenNameFr)
            throw new Error("Failed to get token name");
        const decodedName = readFieldCompressedString(tokenNameFr);
        const tokenSymbolFr = results[1]?.[0];
        if (!tokenSymbolFr)
            throw new Error("Failed to get token symbol");
        const decodedSymbol = readFieldCompressedString(tokenSymbolFr);
        const parsedDecimals = Number(results[2]?.[0]?.toBigInt() ?? 0);
        this.tokenInfo = {
            address: address.toString(),
            name: decodedName,
            symbol: decodedSymbol,
            decimals: parsedDecimals,
        };
        return this.tokenInfo;
    }
    // ============================================================
    // PUBLIC WRITE OPERATIONS
    // ============================================================
    async sendToken(recipient, amount, options) {
        this.assertPositiveAmount(amount, "Send");
        this.emitInit();
        const userAccount = options?.userAccount ?? this.account;
        const useRawAmount = options?.useRawAmount ?? false;
        const tokenContract = await this.requireTokenContract();
        const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount);
        const sendOptions = await this.getSendOptions(userAccount.getAddress(), options);
        const humanReadableAmount = await this.formatAmount(rawAmount);
        const initFn = async () => {
            const interaction = tokenContract.methods.transfer_private_to_private(userAccount.getAddress(), recipient, rawAmount, 0);
            return { interaction, amount: rawAmount, humanReadableAmount, recipient };
        };
        const buildResult = ({ txHash, receipt, amount, humanReadableAmount, recipient, }) => ({
            txHash,
            receipt,
            amount,
            humanReadableAmount,
            recipient: recipient.toString(),
        });
        return this.sendAndWait(initFn, buildResult, {
            sendOptions,
            profile: options?.profile,
        });
    }
    async mintToken(recipient, amount, options) {
        this.assertPositiveAmount(amount, "Mint");
        this.emitInit();
        const userAccount = options?.userAccount ?? this.account;
        const useRawAmount = options?.useRawAmount ?? false;
        const tokenContract = await this.requireTokenContract();
        const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount);
        const humanReadableAmount = await this.formatAmount(rawAmount);
        const sendOptions = await this.getSendOptions(userAccount.getAddress(), options);
        const initFn = async () => {
            const interaction = tokenContract.methods.mint_to_private(recipient, rawAmount);
            return { interaction, amount: rawAmount, humanReadableAmount, recipient };
        };
        const buildResult = ({ txHash, receipt, amount, humanReadableAmount, recipient, }) => ({
            txHash,
            receipt,
            amount,
            humanReadableAmount,
            recipient: recipient.toString(),
        });
        return this.sendAndWait(initFn, buildResult, {
            sendOptions,
            profile: options?.profile,
        });
    }
    // ============================================================
    // PUBLIC DEPLOY OPERATIONS
    // ============================================================
    async deployToken(name, symbol, decimals, options) {
        await this.ensureContractsRegistered();
        const deployerAccount = options?.deployerAccount ?? this.account;
        const minter = options?.minter ?? deployerAccount.getAddress();
        const admin = deployerAccount.getAddress();
        const tokenArtifact = await this.contractService.getArtifactForContract(this.contractName);
        const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options);
        const deployMethod = Contract.deploy(this.wallet, tokenArtifact, [name, symbol, decimals, minter, admin], "constructor_with_minter");
        if (options?.profile) {
            await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() });
        }
        const deploy = await deployMethod.send({
            contractAddressSalt: Fr.random(),
            universalDeploy: true,
            ...sendOptions,
        });
        this.tokenContract = deploy.contract;
        this.contractAddress = this.tokenContract.address;
        await this.contractService.setContractAddress(this.contractName, this.tokenContract.address);
        return this.tokenContract;
    }
    // ============================================================
    // PUBLIC UTILITIES
    // ============================================================
    async parseAmount(amount) {
        const tokenInfo = await this.fetchTokenInformation();
        try {
            return parseUnits(amount.toString(), tokenInfo.decimals);
        }
        catch {
            throw new Error(`Invalid amount format: ${amount}`);
        }
    }
    async formatAmount(amount) {
        const tokenInfo = await this.fetchTokenInformation();
        try {
            return formatUnits(BigInt(amount), tokenInfo.decimals);
        }
        catch {
            throw new Error(`Invalid amount format: ${amount}`);
        }
    }
    // ============================================================
    // PRIVATE HELPERS
    // ============================================================
    assertPositiveAmount(amount, operation) {
        const numAmount = typeof amount === "bigint" ? amount : Number(amount);
        if (numAmount <= 0) {
            throw new Error(`${operation} amount must be greater than zero`);
        }
    }
    // ============================================================
    // PAYLINK CONSTRUCTION HELPERS
    // ============================================================
    async constructTransferCallAuthwit(amount, sender, contractAddress) {
        const tokenContract = await this.requireTokenContract();
        const transferCall = tokenContract.methods.transfer_private_to_private(sender, contractAddress, amount, 0);
        const authwit = await this.wallet.createAuthWit(sender, {
            caller: contractAddress,
            call: await transferCall.getFunctionCall(),
        });
        return authwit;
    }
    /**
     * Construct an authwit for a caller to burn_private from a given address.
     * Used by TokenBridgeService for exit_to_l1_private (bridge calls burn_private on behalf of user).
     */
    async constructBurnCallAuthwit(from, amount, caller, nonce) {
        const tokenContract = await this.requireTokenContract();
        const burnCall = tokenContract.methods.burn_private(from, amount, nonce);
        const authwit = await this.wallet.createAuthWit(from, {
            caller,
            call: await burnCall.getFunctionCall(),
        });
        return authwit;
    }
}
//# sourceMappingURL=TokenService.js.map