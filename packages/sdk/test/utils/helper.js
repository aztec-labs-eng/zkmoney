import { createAztecNodeClient } from "@aztec/aztec.js/node";
import { Contract } from "@aztec/aztec.js/contracts";
import { loadContractArtifact } from "@aztec/stdlib/abi";
import { ContractService, getSponsoredFPCInstance, getSponsoredFeePaymentMethod, NodeContractServiceStorage, CONTRACT_SERVICE_VERSION, Network, } from "../../src/index.js";
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js";
import { assert } from "ts-essentials";
import dotenv from "dotenv";
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC";
import { SANDBOX_URL } from "./constants.js";
import { getInitialTestAccountsData } from "@aztec/accounts/testing";
dotenv.config();
// Local imports
const getTokenArtifact = async () => {
    // if (process.env.USE_LOCAL_ARTIFACT === "true") {
    //   console.log("loading artifact from local token")
    // const artifactJson = await import(
    //   "../../src/artifacts/target/wonderland_token/token_contract-Token.json"
    // )
    const artifactJson = await import("../../../contracts/src/artifacts/target/obsidion_token/obsidion_token-ObsidionToken.json");
    const artifact = loadContractArtifact(artifactJson);
    return artifact;
    // } else {
    // console.log("loading artifact from wonderland")
    // const artifact = await import("@defi-wonderland/aztec-standards/current/artifacts/Token.js")
    // return artifact.TokenContractArtifact
    // }
};
export const setupTest = async (
// disable this if you test obsidion account's entrypoint logic
simulatedSimulations = true) => {
    const node = createAztecNodeClient(SANDBOX_URL);
    const wallet = await ObsidionWalletTest.create(node);
    if (simulatedSimulations) {
        wallet.enableSimulatedSimulations();
    }
    const accountsData = await getInitialTestAccountsData();
    const secretKeys = [];
    const accounts = await Promise.all(accountsData.map(async (accountData) => {
        secretKeys.push(accountData.secret);
        const manager = await wallet.createSchnorrAccount(accountData.secret, accountData.salt, accountData.signingKey);
        const completeAddress = await manager.getCompleteAddress();
        return manager.getAccountContract().getAccount(completeAddress);
    }));
    // Register all accounts with the wallet at once
    await wallet.setAccounts(accounts);
    const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true";
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX);
    // clear the contract service instance if exits
    ContractService.resetInstance();
    const contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, Network.SANDBOX, {
        useHardcodedArtifact: isLocalArtifact,
        useLocalArtifactForToken: isLocalArtifact,
    });
    const sponsoredFPCInstance = await getSponsoredFPCInstance();
    console.log("registering sponsored fpc contract...");
    await wallet.pxe.registerContract({
        instance: sponsoredFPCInstance,
        artifact: SponsoredFPCContractArtifact,
    });
    // Get fee payment method for direct contract method calls (not going through services)
    const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe);
    return {
        node,
        pxe: wallet.pxe,
        wallet,
        accounts,
        secretKeys,
        contractService,
        sponsoredFeePaymentMethod,
    };
};
/**
 * Setup an additional PXE that shares the same node.
 * Useful for two-PXE testing scenarios (e.g., user PXE + admin PXE).
 *
 * @param node - The shared AztecNode from the primary setup
 * @param simulatedSimulations - Whether to enable simulated simulations
 * @param dataDirectory - Optional unique data directory (defaults to pxe-{timestamp})
 */
export const setupAdditionalPXE = async (node, simulatedSimulations = true, dataDirectory) => {
    // Create a new PXE with a unique data directory
    const wallet = await ObsidionWalletTest.create(node, {
        dataDirectory: dataDirectory ?? `pxe-${Date.now()}`,
    });
    if (simulatedSimulations) {
        wallet.enableSimulatedSimulations();
    }
    // Get initial test accounts - create all three accounts for flexibility
    const accountsData = await getInitialTestAccountsData();
    const secretKeys = [];
    const accounts = await Promise.all(accountsData.map(async (accountData) => {
        secretKeys.push(accountData.secret);
        const manager = await wallet.createSchnorrAccount(accountData.secret, accountData.salt, accountData.signingKey);
        const completeAddress = await manager.getCompleteAddress();
        return manager.getAccountContract().getAccount(completeAddress);
    }));
    // Register all accounts with the wallet at once
    await wallet.setAccounts(accounts);
    // Register sponsored FPC
    const sponsoredFPCInstance = await getSponsoredFPCInstance();
    await wallet.pxe.registerContract({
        instance: sponsoredFPCInstance,
        artifact: SponsoredFPCContractArtifact,
    });
    // Get fee payment method for direct contract method calls (not going through services)
    const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe);
    return {
        wallet,
        accounts,
        secretKeys,
        sponsoredFeePaymentMethod,
    };
};
export const compBigIntArrayAndBuffer = (bgArray, buffer) => {
    const strArray1 = bgArray.map((bigint) => bigint.toString());
    const strArray2 = Array.from(buffer).map((value) => value.toString());
    console.log("strArray1: ", strArray1);
    console.log("strArray2: ", strArray2);
    let result = true;
    for (let i = 0; i < strArray1.length; i++) {
        if (strArray1[i] != strArray2[i]) {
            result = false;
        }
    }
    return result;
};
export async function deployTestToken(adminWallet, adminAddress, minterAddress, recipientAddress, initialAdminBalance, logger, name = "Test Token", symbol = "TT", decimals = 18n, options) {
    console.log("deploying token contract...");
    if (logger) {
        logger.info(`Deploying Token contract...`);
    }
    const sendOptions = options ?? (await adminWallet.getDefaultSendOptions(adminAddress));
    const tokenArtifact = await getTokenArtifact();
    const deployment = Contract.deploy(adminWallet, tokenArtifact, [name, symbol, decimals, minterAddress, adminAddress], "constructor_with_minter");
    console.log("deployment created");
    let contract;
    try {
        const deployResult = await deployment.send(sendOptions);
        contract = deployResult.contract;
    }
    catch (err) {
        console.error("DEPLOY SEND FAILED\n", err instanceof Error ? err.stack : err);
        throw err;
    }
    console.log("contract deployed");
    if (initialAdminBalance > 0n) {
        console.log("minting tokens to private");
        // Minter is minting to herself so contract as minter is the same as contract as recipient
        await mintTokensToPrivate(contract, adminWallet, recipientAddress, initialAdminBalance, sendOptions);
    }
    if (logger) {
        logger.info("L2 contract deployed");
    }
    return { contract, instance: await deployment.getInstance(), artifact: tokenArtifact };
}
export async function mintTokensToPrivate(token, minterWallet, recipient, amount, options) {
    const tokenArtifact = await getTokenArtifact();
    const tokenAsMinter = (await Contract.at(token.address, tokenArtifact, minterWallet));
    assert(tokenAsMinter, "Token contract not found");
    if (!tokenAsMinter.methods) {
        throw new Error("Token contract methods not available");
    }
    await tokenAsMinter.methods.mint_to_private(recipient, amount).send(options);
}
export function calculateTotalGates(profileResult) {
    let totalGates = 0;
    if (profileResult && profileResult.executionSteps) {
        for (const step of profileResult.executionSteps) {
            if (step.gateCount) {
                totalGates += step.gateCount;
            }
        }
    }
    return totalGates;
}
//# sourceMappingURL=helper.js.map