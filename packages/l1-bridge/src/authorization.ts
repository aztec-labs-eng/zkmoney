import {
  keccak256,
  encodePacked,
  type Hex,
} from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";

/**
 * Type for signed EIP-7702 authorization
 * Can have either yParity or v (viem returns one or the other)
 */
export type SignedAuthorization = {
  contractAddress: `0x${string}`;
  chainId: number;
  nonce: number;
  r: `0x${string}`;
  s: `0x${string}`;
  yParity?: number;
  v?: bigint;
};

/**
 * Sign EIP-7702 authorization for delegating EOA to BridgePolicy contract
 *
 * @param privateKey The EOA private key
 * @param policyAddress The BridgePolicy contract address
 * @param chainId The chain ID (0 for all chains)
 * @param nonce The EOA's current nonce
 * @returns The signed authorization
 */
export async function signEIP7702Authorization(
  privateKey: `0x${string}`,
  policyAddress: `0x${string}`,
  chainId: bigint,
  nonce: bigint
): Promise<SignedAuthorization> {
  const account = privateKeyToAccount(privateKey);

  // Sign the authorization using viem's experimental_signAuthorization
  // Format: keccak256(0x05 || rlp([chainId, address, nonce]))
  const authorization = await account.experimental_signAuthorization({
    contractAddress: policyAddress,
    chainId: Number(chainId),
    nonce: Number(nonce),
  });

  return authorization;
}

/**
 * Sign init parameters to prevent relayer substitution attack
 * The user must sign: keccak256(eoa || recipient || derivationIndex || portal || token)
 *
 * IMPORTANT: Uses raw ECDSA signature (no Ethereum message prefix)
 * because the contract uses ECDSA.recover with the raw digest.
 *
 * @param privateKey The EOA private key
 * @param eoaAddress The EOA address (must match the key)
 * @param recipient The Aztec recipient address (bytes32)
 * @param derivationIndex The derivation index
 * @param portal The TokenPortal address
 * @param token The ERC20 token address
 * @returns The signature (r || s || v in compact form)
 */
export async function signInitParams(
  privateKey: `0x${string}`,
  eoaAddress: `0x${string}`,
  recipient: `0x${string}`,
  derivationIndex: bigint,
  portal: `0x${string}`,
  token: `0x${string}`
): Promise<`0x${string}`> {
  // Compute the digest: keccak256(eoa || recipient || derivationIndex || portal || token)
  // Must match what the contract computes in initRecipientHash
  const digest = keccak256(
    encodePacked(
      ["address", "bytes32", "uint64", "address", "address"],
      [eoaAddress, recipient as `0x${string}`, derivationIndex, portal, token]
    )
  );

  // Sign the raw digest (NO message prefix)
  // This is important: ECDSA.recover expects raw signature over digest
  const { r, s, v } = await sign({
    hash: digest,
    privateKey,
  });

  // Convert to compact signature format: r (32 bytes) || s (32 bytes) || v (1 byte)
  // v is 27 or 28, we encode as single byte
  const vByte = v === 27n ? "1b" : "1c";
  const signature = `${r}${s.slice(2)}${vByte}` as `0x${string}`;

  return signature;
}

/**
 * Parameters needed for setting up a deposit EOA
 */
export interface DepositEOASetupParams {
  /** The EOA private key */
  privateKey: `0x${string}`;
  /** The EOA address */
  eoaAddress: `0x${string}`;
  /** The BridgePolicy contract address */
  policyAddress: `0x${string}`;
  /** The Aztec recipient address (bytes32) */
  recipient: `0x${string}`;
  /** The derivation index for this EOA */
  derivationIndex: bigint;
  /** The TokenPortal address */
  portal: `0x${string}`;
  /** The ERC20 token address */
  token: `0x${string}`;
  /** The L1 chain ID */
  chainId: bigint;
  /** The EOA's current nonce */
  nonce: bigint;
}

/**
 * Create all signatures needed to set up a deposit EOA
 *
 * @param params Setup parameters
 * @returns EIP-7702 authorization and init params signature
 */
export async function createDepositEOASignatures(
  params: DepositEOASetupParams
): Promise<{
  authorization: SignedAuthorization;
  initSignature: `0x${string}`;
}> {
  const authorization = await signEIP7702Authorization(
    params.privateKey,
    params.policyAddress,
    params.chainId,
    params.nonce
  );

  const initSignature = await signInitParams(
    params.privateKey,
    params.eoaAddress,
    params.recipient,
    params.derivationIndex,
    params.portal,
    params.token
  );

  return { authorization, initSignature };
}
