import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';

import { deployAccount } from '@obsidion/l1-contracts/account.js';
import { claimName, signDomainAuth, updateRegistrationController } from '@obsidion/l1-contracts/name_registry.js';
import { type Address, type Hex, type PublicClient, bytesToHex, keccak256, toBytes } from 'viem';
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

/** The registry only accepts on-curve public keys, and no suite resolves these names, so a record carries the
 * secp256k1 generator. */
export const SECP256K1_G = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};

/**
 * Deploys an Oxide account for a fresh bootstrap key and claims `name` for it, with the domain owner acting as the
 * registration controller. The account has no auth key, so its bootstrap key signs for it. The caller sets the real
 * controller afterwards.
 */
export async function deployNamedAccount(
  l1Client: ExtendedViemWalletClient,
  publicClient: PublicClient,
  args: {
    contracts: { nameRegistry: Address; accountFactory: Address };
    domainOwner: PrivateKeyAccount;
    nonce: bigint;
    name: string;
  },
): Promise<{ bootstrap: PrivateKeyAccount; owner: Address; nameHash: Hex }> {
  const { contracts } = args;
  const bootstrap = privateKeyToAccount(generatePrivateKey());
  const { account: owner } = await deployAccount(l1Client, publicClient, contracts.accountFactory, bootstrap.address, {
    waitForReceipt: true,
  });
  const nameHash = keccak256(toBytes(args.name));
  await updateRegistrationController(l1Client, publicClient, contracts.nameRegistry, args.domainOwner.address);
  const domainAuth = await signDomainAuth(args.domainOwner, {
    chainId: l1Client.chain.id,
    nameRegistry: contracts.nameRegistry,
    nameHash,
    userAddress: owner,
    nonce: args.nonce,
    deadline: (await publicClient.getBlock()).timestamp + 3_600n,
  });
  await claimName(l1Client, publicClient, contracts.nameRegistry, nameHash, owner, domainAuth);
  return { bootstrap, owner, nameHash };
}

/** A stand-in encrypted wallet key of the real size: 62 bytes. */
export const ENCRYPTED_WALLET_KEY = bytesToHex(new Uint8Array(62).fill(0xee));
