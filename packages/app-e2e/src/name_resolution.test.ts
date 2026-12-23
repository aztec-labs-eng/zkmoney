import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { getUserRecord } from '@obsidion/l1-contracts/account_metadata_registry.js';
import { deriveSharedSecretSalt, generateOperatorKeyPair } from '@obsidion/l1-contracts/resolver_shared_secret.js';
import { encodeResolve, resolveWithProof } from '@obsidion/l1-contracts/sipa_resolver.js';
import { generateResolutionProof } from '@obsidion/resolver-proof/index.js';
import {
  bytesToHex,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  parseAbiParameters,
  toFunctionSelector,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type L1Chain, startL1Chain } from './test_utils/l1/chain.js';
import {
  ADDR_RESOLVER_ABI,
  DEPLOYER_PRIVATE_KEY,
  DOMAIN_OWNER_PRIVATE_KEY,
  NAME,
  NAME_HASH,
  SECONDS_PER_DAY,
  USER_L2_ADDRESS,
  USER_PRIVATE_KEY,
  USER_RESOLVER_SHARED_SECRET,
  deployResolverStack,
  predictResolvedSipa,
  registerResolverOperatorAndUser,
} from './test_utils/resolver/name_resolution.js';
import { bytes32, expectOffchainLookup } from './utils.js';

const RESOLVER_URL = 'https://gateway.example.com/resolve';

// Similar to `resolver_service.test.ts` but the resolver service is NOT running. Instead the test plays the resolver'
// role inline — derives the salt from the user's resolver shared secret, generates the proof, builds the response — and drives
// the SIPAResolver directly with
// ccipRead off, checking that the crypto, circuit, and on-chain verifier compose (including the exact OffchainLookup
// shape and public-input layout).
//
// Note: I think it will be a good idea to eventually drop this as it's not a real e2e and we have
// `resolver_service.test.ts` but it seems valuable to keep it around for now as it's something in between a real e2e
// testing production flow and a unit test.
describe('name resolution', () => {
  let chain: L1Chain;

  beforeAll(async () => {
    chain = await startL1Chain();
  });

  afterAll(async () => {
    await chain?.stop();
  });

  it('resolves a registered name with the real SIPA registry stack and resolver circuit proof', async () => {
    const deployer = privateKeyToAccount(DEPLOYER_PRIVATE_KEY);
    const user = privateKeyToAccount(USER_PRIVATE_KEY);
    const domainOwner = privateKeyToAccount(DOMAIN_OWNER_PRIVATE_KEY);
    const { publicClient } = chain;
    const deployerWallet = chain.walletFor(deployer);

    const {
      forwardingTableAddress,
      nameRegistryAddress,
      accountMetadataRegistryAddress,
      depositSIPAFactoryAddress,
      sipaResolverAddress,
    } = await deployResolverStack({
      deployerWallet,
      publicClient,
      deployer,
      domainOwner,
    });
    await registerResolverOperatorAndUser({
      deployerWallet,
      publicClient,
      deployer,
      domainOwner,
      user,
      nameRegistryAddress,
      accountMetadataRegistryAddress,
      forwardingTableAddress,
      resolverUrl: RESOLVER_URL,
      operatorPublicKey: (await generateOperatorKeyPair()).publicKey,
    });
    const { sharedSecretCommitment } = await getUserRecord(publicClient, accountMetadataRegistryAddress, user.address);

    const resolveData = encodeFunctionData({ abi: ADDR_RESOLVER_ABI, functionName: 'addr', args: [NAME_HASH] });
    const offchainLookup = await expectOffchainLookup(publicClient, sipaResolverAddress, NAME, resolveData);
    expect(offchainLookup.sender.toLowerCase()).toBe(sipaResolverAddress.toLowerCase());
    expect(offchainLookup.urls).toEqual([RESOLVER_URL]);
    expect(offchainLookup.callData).toBe(encodeResolve(NAME, resolveData));
    expect(offchainLookup.callbackFunction).toBe(toFunctionSelector('resolveWithProof(bytes,bytes)'));
    expect(offchainLookup.extraData).toBe(encodeAbiParameters(parseAbiParameters('bytes32, bool'), [NAME_HASH, false]));

    const block = await publicClient.getBlock();
    const day = Number(block.timestamp / SECONDS_PER_DAY);
    const nonce = 42;
    const salt = await deriveSharedSecretSalt(USER_RESOLVER_SHARED_SECRET, user.address, day, nonce);
    const generated = await generateResolutionProof({
      day,
      nonce,
      sharedSecret: USER_RESOLVER_SHARED_SECRET,
      account: EthAddress.fromString(user.address),
      userL2Address: USER_L2_ADDRESS,
    });
    // The deposit intent is the recipient commitment alone; the SIPA address commits to its keccak.
    const { recipientCommitment, sipa: predictedSipa } = await predictResolvedSipa(
      publicClient,
      depositSIPAFactoryAddress,
      { salt, account: user.address, l2Address: USER_L2_ADDRESS },
    );

    expect(generated.publicInputs).toEqual([
      recipientCommitment,
      bytesToHex(salt.toBuffer()),
      sharedSecretCommitment,
      bytes32(BigInt(user.address)),
      USER_L2_ADDRESS.toString(),
      bytes32(BigInt(day)),
    ]);

    const response = encodeAbiParameters(parseAbiParameters('bytes,bytes32[],address'), [
      bytesToHex(generated.proof),
      generated.publicInputs,
      predictedSipa,
    ]);
    const resolved = await resolveWithProof(publicClient, sipaResolverAddress, response, offchainLookup.extraData);
    const [sipa] = decodeAbiParameters(parseAbiParameters('address'), resolved);

    expect(sipa.toLowerCase()).toBe(predictedSipa.toLowerCase());
  });
});
