/**
 * L1 Contract Deployment utilities
 *
 * Deploys BridgePolicy, ObsidionTokenPortal, and test ERC20 contracts
 */
import {
  type PublicClient,
  type WalletClient,
  type Address,
  getContract,
} from "viem";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** MockERC20 decimals — mirrors USDC (6 decimals) */
export const MOCK_TOKEN_DECIMALS = 6;

/**
 * Load compiled contract artifact from Foundry output
 */
function loadArtifact(contractName: string): { abi: any; bytecode: `0x${string}` } {
  const artifactPath = join(__dirname, "..", "out", `${contractName}.sol`, `${contractName}.json`);
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"));
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object as `0x${string}`,
  };
}

/**
 * Deploy a contract using Foundry-compiled bytecode
 */
async function deployContract(
  walletClient: WalletClient,
  publicClient: PublicClient,
  name: string,
  constructorArgs: any[] = []
): Promise<Address> {
  const { abi, bytecode } = loadArtifact(name);
  const account = walletClient.account!;
  const chain = walletClient.chain!;

  const hash = await walletClient.deployContract({
    account,
    chain,
    abi,
    bytecode,
    args: constructorArgs,
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash });

  if (!receipt.contractAddress) {
    throw new Error(`Failed to deploy ${name}`);
  }

  return receipt.contractAddress;
}

/**
 * Deployment result with all contract addresses
 */
export interface DeploymentResult {
  bridgePolicy: Address;
  tokenPortal: Address;
  testToken: Address;
  registryAddress: Address;
  stealthDepositFactory?: Address;
}

/**
 * Deploy all L1 bridge contracts for testing
 * 
 * Note: The portal is deployed but NOT initialized. Call initializePortal()
 * after deploying the L2 bridge to complete the setup.
 *
 * @param walletClient - Wallet client for deploying contracts
 * @param publicClient - Public client for waiting on transactions
 * @param registryAddress - Aztec registry address (from sandbox)
 * @returns Deployment result with all addresses
 */
export async function deployBridgeContracts(
  walletClient: WalletClient,
  publicClient: PublicClient,
  registryAddress: Address,
): Promise<DeploymentResult> {
  const account = walletClient.account!;
  console.log(`Deploying contracts from ${account.address}...`);

  // 1. Deploy MockERC20 for testing (from test contract)
  // Note: MockERC20 has no constructor args - uses default values
  console.log("Deploying MockERC20...");
  const mockERC20Artifact = loadMockERC20Artifact();
  const tokenHash = await walletClient.deployContract({
    account,
    chain: walletClient.chain!,
    abi: mockERC20Artifact.abi,
    bytecode: mockERC20Artifact.bytecode,
    args: [], // No constructor args
  });
  const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash });
  const testToken = tokenReceipt.contractAddress!;
  console.log(`  MockERC20 deployed at: ${testToken}`);

  // 2. Deploy BridgePolicy
  console.log("Deploying BridgePolicy...");
  const bridgePolicy = await deployContract(walletClient, publicClient, "BridgePolicy", [
    account.address, // admin
  ]);
  console.log(`  BridgePolicy deployed at: ${bridgePolicy}`);

  // 3. Deploy ObsidionTokenPortal (without initialization)
  console.log("Deploying ObsidionTokenPortal...");
  const tokenPortal = await deployContract(walletClient, publicClient, "ObsidionTokenPortal", []);
  console.log(`  ObsidionTokenPortal deployed at: ${tokenPortal}`);

  // 4. Add portal to BridgePolicy allowlist
  console.log("Adding portal to allowlist...");
  const policyArtifact = loadArtifact("BridgePolicy");
  const policy = getContract({
    address: bridgePolicy,
    abi: policyArtifact.abi,
    client: { public: publicClient, wallet: walletClient },
  });

  const allowHash = await policy.write.setPortalAllowed([tokenPortal, true], { account, chain: walletClient.chain! });
  await publicClient.waitForTransactionReceipt({ hash: allowHash });
  console.log(`  Portal added to allowlist`);

  // 5. Deploy StealthDepositFactory
  console.log("Deploying StealthDepositFactory...");
  const stealthDepositFactory = await deployContract(walletClient, publicClient, "StealthDepositFactory", []);
  console.log(`  StealthDepositFactory deployed at: ${stealthDepositFactory}`);

  return {
    bridgePolicy,
    tokenPortal,
    testToken,
    registryAddress,
    stealthDepositFactory,
  };
}

/**
 * Initialize the ObsidionTokenPortal with the L2 bridge address
 * 
 * Call this after deploying the L2 bridge to complete the portal setup.
 *
 * @param walletClient - Wallet client for sending transaction
 * @param publicClient - Public client for waiting on transactions
 * @param portalAddress - The deployed portal address
 * @param registryAddress - Aztec registry address
 * @param tokenAddress - The underlying ERC20 token address
 * @param l2BridgeAddress - The L2 bridge contract address (as bytes32)
 */
export async function initializePortal(
  walletClient: WalletClient,
  publicClient: PublicClient,
  portalAddress: Address,
  registryAddress: Address,
  tokenAddress: Address,
  l2BridgeAddress: `0x${string}`, // bytes32
): Promise<void> {
  const account = walletClient.account!;
  const portalArtifact = loadArtifact("ObsidionTokenPortal");
  
  const portal = getContract({
    address: portalAddress,
    abi: portalArtifact.abi,
    client: { public: publicClient, wallet: walletClient },
  });

  console.log("Initializing ObsidionTokenPortal...");
  console.log(`  Registry: ${registryAddress}`);
  console.log(`  Token: ${tokenAddress}`);
  console.log(`  L2 Bridge: ${l2BridgeAddress}`);

  const initHash = await portal.write.initialize(
    [registryAddress, tokenAddress, l2BridgeAddress, account.address],
    { account, chain: walletClient.chain! }
  );
  await publicClient.waitForTransactionReceipt({ hash: initHash });
  console.log(`  Portal initialized`);
}

/**
 * Load MockERC20 artifact from test contract output
 */
function loadMockERC20Artifact(): { abi: any; bytecode: `0x${string}` } {
  const artifactPath = join(__dirname, "..", "out", "StealthDeposit.t.sol", "MockERC20.json");
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"));
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object as `0x${string}`,
  };
}

/**
 * Mint test tokens to an address
 */
export async function mintTestTokens(
  walletClient: WalletClient,
  publicClient: PublicClient,
  tokenAddress: Address,
  recipient: Address,
  amount: bigint
): Promise<void> {
  const mockERC20Artifact = loadMockERC20Artifact();
  const token = getContract({
    address: tokenAddress,
    abi: mockERC20Artifact.abi,
    client: { public: publicClient, wallet: walletClient },
  });
  const account = walletClient.account!;

  const hash = await token.write.mint([recipient, amount], { account, chain: walletClient.chain! });
  await publicClient.waitForTransactionReceipt({ hash });
}

export { loadArtifact };
