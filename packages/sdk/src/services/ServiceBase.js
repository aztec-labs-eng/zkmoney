import { EventEmitter } from "eventemitter3";
import { ContractService } from "@obsidion/contracts";
import { Contract, NO_WAIT, } from "@aztec/aztec.js/contracts";
import { TxHash, } from "@aztec/stdlib/tx";
import { waitForTx } from "@aztec/aztec.js/node";
import { TESTNET_TIMEOUT } from "../utils/constants.js";
import { QueueStatus, TransactionProgress } from "../utils/enums.js";
import { createAsyncTransaction } from "../utils/helper.js";
export class ServiceBase extends EventEmitter {
    wallet;
    _lastProfileSteps = undefined;
    /** Delegate whose profile steps are used as fallback when this service has none. */
    _profileDelegate = undefined;
    constructor(wallet) {
        super();
        this.wallet = wallet;
    }
    get lastProfileSteps() {
        return this._lastProfileSteps ?? this._profileDelegate?.lastProfileSteps;
    }
    emitInit() {
        this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING);
    }
    emitProveAndSend() {
        this.emit("status", QueueStatus.PROVING_AND_SENDING, TransactionProgress.PROVING_AND_SENDING);
    }
    emitMining() {
        this.emit("status", QueueStatus.MINING, TransactionProgress.MINING);
    }
    emitSuccess(txHash) {
        this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash);
    }
    emitFailed(txHash) {
        this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash);
    }
    /**
     * Get send options, using provided options or falling back to wallet defaults.
     * @param from - The sender address for default options
     * @param options - Optional method options that may contain sendOptions
     * @returns SendInteractionOptions to use for the transaction
     */
    async getSendOptions(from, options) {
        return options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(from));
    }
    /**
     * Internal helper to log profile results as a formatted table.
     * @param executionSteps - The execution steps from the profile result
     * @param label - Label to display in the header (string or array of strings)
     */
    logProfileResult(executionSteps, label) {
        let totalGateCount = 0;
        const steps = [];
        for (const step of executionSteps) {
            steps.push({
                id: steps.length + 1,
                method: step.functionName,
                gateCount: step.gateCount ?? 0,
            });
            totalGateCount += step.gateCount ?? 0;
        }
        // Create table header
        console.log("\n" + "=".repeat(80));
        console.log("EXECUTION PROFILE: ", label);
        console.log("=".repeat(80));
        // Table header
        console.log("┌─────┬──────────────────────────────────────┬─────────────┐");
        console.log("│ ID  │ Method                               │ Gate Count  │");
        console.log("├─────┼──────────────────────────────────────┼─────────────┤");
        // Table rows
        for (const step of steps) {
            const id = step.id.toString().padStart(3);
            const method = step.method.padEnd(36);
            const gateCount = step.gateCount.toString().padStart(11);
            console.log(`│ ${id} │ ${method} │ ${gateCount} │`);
        }
        // Table footer with total
        console.log("├─────┼──────────────────────────────────────┼─────────────┤");
        const totalStr = totalGateCount.toString().padStart(11);
        console.log(`│     │ TOTAL                                │ ${totalStr} │`);
        console.log("└─────┴──────────────────────────────────────┴─────────────┘");
        console.log("=".repeat(80) + "\n");
    }
    /**
     * Profile a contract interaction and log gate counts.
     * This profiles the transaction without actually sending it.
     * @param interaction The contract function interaction or deploy method to profile
     * @param options Simulation options including the 'from' address
     */
    async profileInteraction(interaction, options) {
        const result = await interaction.profile({
            ...options,
            profileMode: "gates",
            skipProofGeneration: true,
        });
        const executionNames = (await interaction.request()).calls.map((call) => call.name);
        this.logProfileResult(result.executionSteps, executionNames);
        const steps = result.executionSteps.map((step) => ({
            method: step.functionName,
            gateCount: step.gateCount ?? 0,
        }));
        this._lastProfileSteps = steps;
        return steps;
    }
    /**
     * Helper to send a transaction and wait for completion with standardized emit lifecycle.
     * Supports optional profiling before sending the transaction.
     *
     * @param initFn Function that returns the interaction and any extra data { interaction, ...extra }
     * @param buildResult Function that transforms the result after tx is mined (can be async)
     * @param options Optional options including sendOptions and profile flag
     */
    sendAndWait(initFn, buildResult, options) {
        return createAsyncTransaction(async () => {
            try {
                this.emitProveAndSend();
                const init = await initFn();
                // Profile if requested (capsules from sendOptions must also be available during simulation)
                if (options?.profile && options.sendOptions?.from) {
                    const capsules = options.sendOptions?.capsules;
                    const interactionToProfile = capsules?.length
                        ? init.interaction.with({ capsules })
                        : init.interaction;
                    this._lastProfileSteps = await this.profileInteraction(interactionToProfile, {
                        from: options.sendOptions.from,
                        additionalScopes: options.sendOptions.additionalScopes,
                    });
                }
                // Send the transaction (sendOptions must be provided by the service method)
                if (!options?.sendOptions) {
                    throw new Error("sendOptions must be provided to sendAndWait");
                }
                // TODO: add simulation and gas estimation
                // //simulate first to check if the transaction is valid
                // try {
                //   const sim = await init.interaction.simulate({
                //     ...options.sendOptions,
                //   })
                //   console.log("sim: ", sim)
                // } catch (error: any) {
                //   console.log("[ServiceBase] SimulationError:", error?.message ?? error)
                //   throw error
                // }
                // Send with NO_WAIT to get txHash immediately
                const { txHash } = await init.interaction.send({
                    ...options.sendOptions,
                    wait: NO_WAIT,
                });
                return { ...init, txHash: txHash.toString() };
            }
            catch (error) {
                this.emitFailed(undefined);
                throw error;
            }
        }, async (init) => {
            try {
                this.emitMining();
                // Use waitForTx to wait for the transaction to be mined
                const receipt = await waitForTx(this.wallet.node, TxHash.fromString(init.txHash), {
                    timeout: TESTNET_TIMEOUT,
                });
                this.emitSuccess(init.txHash);
                const { interaction, ...rest } = init;
                return await buildResult({ ...rest, receipt });
            }
            catch (error) {
                this.emitFailed(init.txHash);
                throw error;
            }
        });
    }
    /**
     * Helper to send an ExecutionPayload and wait for completion with standardized emit lifecycle.
     * Use this when you need to send a merged payload (multiple calls) via an account's entrypoint.
     *
     * Unlike `sendAndWait`, this method expects the caller to provide a function that returns
     * a receipt directly (since the new API waits by default).
     *
     * @param sendFn Function that sends the payload and returns FieldsOf<TxReceipt>
     * @param buildResult Function that transforms the result after tx is mined (can be async)
     * @param options Optional profiling options
     *
     * @example
     * ```typescript
     * const setupPayload = await this.buildSetupPayload(account, token)
     * return this.sendAndWaitPayload(
     *   async () => account.sendPayload(setupPayload, feePaymentMethod),
     *   (receipt) => ({ txHash: receipt.txHash.toString() }),
     *   {
     *     profile: true,
     *     payloadForProfile: setupPayload,
     *     profileFrom: account.getAddress(),
     *     profileLabel: "setup-payload"
     *   }
     * )
     * ```
     */
    sendAndWaitPayload(sendFn, buildResult, options) {
        return createAsyncTransaction(async () => {
            try {
                this.emitProveAndSend();
                // Profile if requested
                if (options?.profile && options?.payloadForProfile && options?.profileFrom) {
                    this._lastProfileSteps = await this.profilePayload(options.payloadForProfile, options.profileFrom, options.profileLabel);
                }
                this.emitMining();
                const receipt = await sendFn();
                const txHash = receipt.txHash.toString();
                this.emitSuccess(txHash);
                return { receipt, txHash };
            }
            catch (error) {
                this.emitFailed(undefined);
                throw error;
            }
        }, async (init) => {
            try {
                return await buildResult(init.receipt);
            }
            catch (error) {
                this.emitFailed(init.txHash);
                throw error;
            }
        });
    }
    /**
     * Profile an ExecutionPayload and log gate counts.
     * Use this for transactions built from merged payloads that go through an account's entrypoint.
     *
     * @param payload - The execution payload to profile
     * @param from - The sender address for profiling context
     * @param label - Optional label for the profile output
     */
    async profilePayload(payload, from, label) {
        const result = await this.wallet.profileTx(payload, {
            from,
            profileMode: "gates",
            skipProofGeneration: true,
        });
        const displayLabel = label ?? payload.calls.map((call) => call.name).join(", ");
        this.logProfileResult(result.executionSteps, displayLabel);
        const steps = result.executionSteps.map((step) => ({
            method: step.functionName,
            gateCount: step.gateCount ?? 0,
        }));
        this._lastProfileSteps = steps;
        return steps;
    }
    /**
     * Profile a TxExecutionRequest and log gate counts.
     * Use this for transactions built manually (e.g., recovery entrypoints)
     * that don't go through ContractFunctionInteraction.
     *
     * @param txRequest - The transaction execution request to profile
     * @param label - Optional label for the profile output
     */
    async profileTxRequest(txRequest, label) {
        const result = await this.wallet.pxe.profileTx(txRequest, {
            profileMode: "gates",
            skipProofGeneration: true,
            scopes: [txRequest.origin],
        });
        const displayLabel = label ?? txRequest.functionSelector.toString();
        this.logProfileResult(result.executionSteps, displayLabel);
        const steps = result.executionSteps.map((step) => ({
            method: step.functionName,
            gateCount: step.gateCount ?? 0,
        }));
        this._lastProfileSteps = steps;
        return steps;
    }
    /**
     * Helper to send a TxExecutionRequest and wait for completion with standardized emit lifecycle.
     * Use this for transactions that are built manually (e.g., recovery entrypoints with auth witnesses
     * and capsules) that don't go through ContractFunctionInteraction.
     *
     * @param buildFn Function that builds and returns the TxExecutionRequest and any extra data
     * @param buildResult Function that transforms the result after tx is mined (can be async)
     * @param options Optional profiling options
     *
     * @example
     * ```typescript
     * return this.sendAndWaitTxRequest(
     *   async () => {
     *     const txRequest = await this.buildProposeRecoveryTxRequest(params)
     *     return { txRequest }
     *   },
     *   ({ txHash }) => ({ txHash }),
     *   { profile: true, profileLabel: "propose-recovery" }
     * )
     * ```
     */
    sendAndWaitTxRequest(buildFn, buildResult, options) {
        return createAsyncTransaction(async () => {
            try {
                this.emitProveAndSend();
                const init = await buildFn();
                // Profile if requested
                if (options?.profile) {
                    this._lastProfileSteps = await this.profileTxRequest(init.txRequest, options.profileLabel);
                }
                // Prove the transaction
                const provenTx = await this.wallet.pxe.proveTx(init.txRequest, [init.txRequest.origin]);
                const tx = provenTx.toTx();
                // Send the transaction
                await this.wallet.node.sendTx(await tx);
                const txHash = (await tx).getTxHash().toString();
                return { ...init, txHash };
            }
            catch (error) {
                this.emitFailed(undefined);
                throw error;
            }
        }, async (init) => {
            try {
                this.emitMining();
                // Use waitForTx to wait for the transaction to be mined
                const receipt = await waitForTx(this.wallet.node, TxHash.fromString(init.txHash), {
                    timeout: TESTNET_TIMEOUT,
                });
                this.emitSuccess(init.txHash);
                const { txRequest, ...rest } = init;
                return await buildResult({ ...rest, receipt });
            }
            catch (error) {
                this.emitFailed(init.txHash);
                throw error;
            }
        });
    }
}
export class ServiceContractBase extends ServiceBase {
    static registrationPromises = new Map();
    contractService;
    deploymentInProgress = null;
    contractAddress;
    contractName;
    contract;
    deployer;
    constructor(contractName, wallet, contractAddress, deployer, contractService) {
        super(wallet);
        this.contractService = contractService ?? ContractService.getInstance();
        this.contractName = contractName;
        this.contractAddress = contractAddress;
        this.deployer = deployer;
        this.registerContract();
    }
    getDeployer() {
        if (!this.deployer) {
            throw new Error("Deployer not initialized");
        }
        return this.deployer.getAddress();
    }
    registerContract() {
        if (ServiceContractBase.registrationPromises.has(this.contractName)) {
            return;
        }
        const promise = this.contractService
            .registerContractWithName(this.contractName)
            .catch((error) => {
            console.error(`Error registering contract ${this.contractName}:`, error);
            ServiceContractBase.registrationPromises.delete(this.contractName);
        });
        ServiceContractBase.registrationPromises.set(this.contractName, promise);
    }
    async ensureContractsRegistered() {
        const promise = ServiceContractBase.registrationPromises.get(this.contractName);
        if (promise) {
            await promise;
        }
    }
    async getContractAddress() {
        if (this.contractAddress) {
            return this.contractAddress;
        }
        if (!this.contractAddress) {
            this.contractAddress = await this.contractService.getContractAddress(this.contractName);
            if (!this.contractAddress) {
                throw new Error(`Contract address not found for contract ${this.contractName}`);
            }
        }
        return this.contractAddress;
    }
    async getContract(address) {
        if (this.contract) {
            await this.ensureContractsRegistered();
            return this.contract;
        }
        let contract;
        if (address) {
            contract = await this.contractService.getContractWithArtifactAndAddress(address, this.wallet, await this.contractService.getArtifactForContract(this.contractName));
        }
        else {
            contract = await this.contractService.getContract(this.contractName, this.wallet);
        }
        if (!contract) {
            throw new Error(`Failed to get contract ${this.contractName}`);
        }
        this.contract = contract;
        await this.ensureContractsRegistered();
        return contract;
    }
    async deployContract(args, options) {
        if (this.deploymentInProgress) {
            console.log(`Deployment for contract ${this.contractName} already in progress, waiting...`);
            return this.deploymentInProgress;
        }
        this.deploymentInProgress = this.deployContractInternal(args, options);
        return await this.deploymentInProgress;
    }
    async deployContractInternal(args, options) {
        console.debug(`deploying contract ${this.contractName}...`);
        try {
            const artifact = await this.contractService.getArtifactForContract(this.contractName);
            const defaultOptions = options
                ? options
                : await this.wallet.getDefaultSendOptions(this.getDeployer());
            // Update internal address and store in ContractService
            const deployed = await Contract.deploy(this.wallet, artifact, args).send(defaultOptions);
            this.contract = deployed.contract;
            this.contractAddress = this.contract.address;
            await this.contractService.setContractAddress(this.contractName, this.contract.address);
            return this.contract;
        }
        catch (error) {
            console.error(`Error deploying contract ${this.contractName}:`, error);
            throw error;
        }
        finally {
            this.deploymentInProgress = null;
        }
    }
}
//# sourceMappingURL=ServiceBase.js.map