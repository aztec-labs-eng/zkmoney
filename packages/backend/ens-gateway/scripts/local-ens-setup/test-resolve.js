#!/usr/bin/env tsx
/**
 * Test ENS CCIP-Read resolution against the local setup.
 *
 * Viem handles the full EIP-3668 flow automatically:
 *   resolve() → OffchainLookup revert → gateway fetch → resolveWithProof()
 *
 * Usage: pnpm tsx scripts/local-ens-setup/test-resolve.ts [name]
 */
import { createPublicClient, http, namehash, decodeAbiParameters, getAddress, } from "viem";
import { foundry } from "viem/chains";
import ENSRegistryArtifact from "@ensdomains/ens-contracts/artifacts/contracts/registry/ENSRegistry.sol/ENSRegistry.json" with { type: "json" };
import IExtendedResolverArtifact from "@ensdomains/ens-contracts/artifacts/contracts/resolvers/profiles/IExtendedResolver.sol/IExtendedResolver.json" with { type: "json" };
import { CANONICAL_ENS_ADDRESS } from "./ens-utils.js";
const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545";
const ENSRegistryAbi = ENSRegistryArtifact.abi;
const ResolverAbi = IExtendedResolverArtifact.abi;
// DNS wire-format encode
function dnsEncodeName(name) {
    const labels = name.split(".");
    let hex = "";
    for (const label of labels) {
        hex += label.length.toString(16).padStart(2, "0");
        hex += Buffer.from(label).toString("hex");
    }
    hex += "00";
    return `0x${hex}`;
}
async function main() {
    const client = createPublicClient({
        chain: foundry,
        transport: http(L1_RPC_URL),
    });
    const name = process.argv[2] ?? "alice";
    const fullName = `${name}.zk.money`;
    console.log(`\nResolving: ${fullName}`);
    console.log("=".repeat(50));
    // Step 1: Look up resolver from ENS registry
    const resolverAddr = await client.readContract({
        address: CANONICAL_ENS_ADDRESS,
        abi: ENSRegistryAbi,
        functionName: "resolver",
        args: [namehash("zk.money")],
    });
    console.log(`\n1. Registry resolver for zk.money: ${resolverAddr}`);
    if (resolverAddr === "0x0000000000000000000000000000000000000000") {
        console.error("   No resolver set — is the local ENS setup running?");
        process.exit(1);
    }
    // Step 2: Call resolve() — viem auto-handles CCIP-Read (EIP-3668):
    //   OffchainLookup revert → gateway fetch → resolveWithProof callback
    const dnsName = dnsEncodeName(fullName);
    const addrCallData = ("0x3b3b57de" + "00".repeat(32));
    console.log(`\n2. Calling resolve("${fullName}") with CCIP-Read...`);
    const result = await client.readContract({
        address: resolverAddr,
        abi: ResolverAbi,
        functionName: "resolve",
        args: [dnsName, addrCallData],
    });
    // Step 3: Decode the deposit address
    const [depositAddress] = decodeAbiParameters([{ type: "address" }], result);
    console.log(`   CCIP-Read resolved successfully`);
    console.log(`\n${"=".repeat(50)}`);
    console.log(`\n   ${fullName} → ${getAddress(depositAddress)}`);
    console.log(`\n${"=".repeat(50)}\n`);
}
main().catch((err) => {
    console.error("\nFailed:", err.message ?? err);
    process.exit(1);
});
//# sourceMappingURL=test-resolve.js.map