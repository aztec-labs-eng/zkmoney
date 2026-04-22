import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { Fr } from "@aztec/aztec.js/fields";
import { ServiceContractBase } from "./ServiceBase.js";
import { DEFAULT_CONTRACTS, ObsidionTokenBridgeContract } from "@obsidion/contracts";
export class TokenBridgeService extends ServiceContractBase {
    account;
    tokenService;
    constructor(wallet, account, tokenService) {
        super(DEFAULT_CONTRACTS.obsidionTokenBridge, wallet);
        this.account = account;
        this.tokenService = tokenService;
    }
    static async create(wallet, account, tokenService, relayerUrl) {
        const service = new TokenBridgeService(wallet, account, tokenService);
        // Fetch the relayer's L2 sender address and register it so the PXE
        // can discover incoming claim_private notes from the bridge-relayer.
        if (relayerUrl) {
            try {
                const res = await fetch(`${relayerUrl}/relayer-address`);
                if (res.ok) {
                    const { address } = await res.json();
                    if (address) {
                        await wallet.pxe.registerSender(AztecAddress.fromString(address));
                        console.log("[TokenBridgeService] Registered relayer as sender:", address.slice(0, 10) + "...");
                    }
                }
            }
            catch (err) {
                console.warn("[TokenBridgeService] Could not register relayer sender:", err);
            }
        }
        return service;
    }
    async setToken(tokenAddress, options) {
        await this.ensureContractsRegistered();
        const userAccount = options?.userAccount ?? this.account;
        const bridgeContract = (await this.getContract());
        const sendOptions = await this.getSendOptions(userAccount.getAddress(), options);
        await bridgeContract.methods.set_token(tokenAddress).send(sendOptions);
    }
    async dripToken(amount, options) {
        await this.ensureContractsRegistered();
        const numAmount = Number(amount);
        if (isNaN(numAmount) || numAmount <= 0) {
            throw new Error("Drip amount must be greater than zero");
        }
        const userAccount = options?.userAccount ?? this.account;
        const bridgeContract = (await this.getContract());
        const rawAmount = await this.tokenService.parseAmount(amount);
        const sendOptions = await this.getSendOptions(userAccount.getAddress(), options);
        this.emitInit();
        const initFn = async () => {
            const interaction = bridgeContract.methods.drip_to_private(rawAmount);
            return { interaction };
        };
        const buildResult = ({ txHash }) => ({ txHash });
        return this.sendAndWait(initFn, buildResult, {
            sendOptions,
            profile: options?.profile,
        });
    }
    /**
     * Exit tokens from L2 private balance to L1.
     * Burns tokens on L2 and emits an L2→L1 message for withdrawal on L1.
     */
    async exitToL1Private(l1Recipient, amount, options) {
        await this.ensureContractsRegistered();
        const userAccount = options?.userAccount ?? this.account;
        const useRawAmount = options?.useRawAmount ?? false;
        const bridgeContract = (await this.getContract());
        const rawAmount = useRawAmount ? BigInt(amount) : await this.tokenService.parseAmount(amount);
        // Fresh nonce per call — the authwit's nullifier is derived from the inner
        // hash of the burn call, so reusing nonce=0 across two identical-amount
        // withdrawals emits a duplicate nullifier and the second tx reverts with
        // "Existing nullifier". Must match between the authwit and the bridge call.
        const authwitNonce = Fr.random();
        const authwit = await this.tokenService.constructBurnCallAuthwit(userAccount.getAddress(), rawAmount, bridgeContract.address, authwitNonce);
        const sendOptions = await this.getSendOptions(userAccount.getAddress(), options);
        sendOptions.authWitnesses = [...(sendOptions.authWitnesses ?? []), authwit];
        this.emitInit();
        const humanReadableAmount = await this.tokenService.formatAmount(rawAmount);
        const initFn = async () => {
            const interaction = bridgeContract.methods.exit_to_l1_private(l1Recipient, rawAmount, authwitNonce);
            return { interaction, amount: rawAmount, humanReadableAmount };
        };
        const buildResult = ({ txHash, amount, humanReadableAmount, receipt, }) => ({
            txHash,
            amount,
            humanReadableAmount,
            l1Recipient: l1Recipient.toString(),
            blockNumber: receipt.blockNumber,
        });
        return this.sendAndWait(initFn, buildResult, {
            sendOptions,
            profile: options?.profile,
        });
    }
    async deployBridge(admin, portal, l1ChainId, options) {
        await this.ensureContractsRegistered();
        const deployerAccount = options?.deployerAccount ?? this.account;
        const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options);
        if (options?.profile) {
            const bridgeArtifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.obsidionTokenBridge);
            const deployMethod = ObsidionTokenBridgeContract.deploy(this.wallet, bridgeArtifact, admin, portal, l1ChainId);
            await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() });
        }
        const bridge = await this.deployContract([admin, portal, l1ChainId], {
            ...sendOptions,
            contractAddressSalt: Fr.random(),
            universalDeploy: true,
        });
        return bridge;
    }
}
//# sourceMappingURL=TokenBridgeService.js.map