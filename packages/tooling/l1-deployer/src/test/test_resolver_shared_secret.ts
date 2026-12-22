import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { Fr } from '@aztec-labs/foundation/curves/bn254';
import * as HPKE from 'hpke';
import { type Address, type Hex, bytesToHex, concat, hexToBytes, numberToBytes, sha256 } from 'viem';

import { repoRoot } from '../lib/commands.js';
import { generateOperatorKey, operatorKey, parseRetiredKeys } from '../resolver/operator_key.js';
import { resolverSharedSecretCommitment, sealResolverSharedSecret } from '../resolver/resolver_shared_secret.js';

// The vectors of @obsidion/l1-contracts/resolver_shared_secret.js, the module the wallet seals with and the gateway opens with.
const vectors = JSON.parse(
  readFileSync(path.join(repoRoot, 'packages/l1-contracts/test/fixtures/resolver_shared_secret.json'), 'utf8'),
) as {
  operatorPrivateKey: Hex;
  operatorPublicKey: Hex;
  context: { chainId: string; registry: Address; account: Address; operator: Address };
  sharedSecret: Hex;
  handover: Hex;
  commitments: { account: Address; commitment: Hex }[];
};
const context = { ...vectors.context, chainId: BigInt(vectors.context.chainId) };
const sharedSecret = Fr.fromHexString(vectors.sharedSecret);

// Opens a handover as internal-docs/oxide-periphery/resolver-shared-secret.md lays it out.
async function open(handover: Hex): Promise<Hex> {
  const suite = new HPKE.CipherSuite(HPKE.KEM_MLKEM1024_P384, HPKE.KDF_HKDF_SHA384, HPKE.AEAD_AES_256_GCM);
  const bytes = hexToBytes(handover);
  assert.equal(bytes.length, 1714);
  assert.equal(bytes[0], 1);
  const info = concat([
    numberToBytes(context.chainId, { size: 32 }),
    hexToBytes(context.registry),
    hexToBytes(context.account),
    hexToBytes(context.operator),
  ]);
  const plaintext = await suite.Open(
    await suite.DeserializePrivateKey(hexToBytes(vectors.operatorPrivateKey)),
    bytes.subarray(1, 1666),
    bytes.subarray(1666),
    { info, aad: new TextEncoder().encode('zkmoney/resolver-shared-secret/v1') },
  );
  return bytesToHex(plaintext);
}

test('an operator key expands from its private key as the wallet and the gateway expand it', async () => {
  assert.deepEqual(await operatorKey(vectors.operatorPrivateKey), {
    privateKey: vectors.operatorPrivateKey,
    publicKey: vectors.operatorPublicKey,
    publicKeyHash: sha256(vectors.operatorPublicKey),
  });
  const fresh = await generateOperatorKey();
  assert.deepEqual(await operatorKey(fresh.privateKey), fresh);
});

test('an operator private key is 32 bytes of 0x-hex', async () => {
  const key = vectors.operatorPrivateKey;
  for (const value of ['', '0x', key.slice(0, -2), `${key}00`, key.slice(2)]) {
    await assert.rejects(operatorKey(value), /an operator private key is 32 bytes of 0x-hex/);
  }
});

test('retired operator keys are a JSON array of private keys', () => {
  const key = vectors.operatorPrivateKey;
  assert.deepEqual(parseRetiredKeys('[]'), []);
  assert.deepEqual(parseRetiredKeys(JSON.stringify([`0x${key.slice(2).toUpperCase()}`])), [key]);
  for (const value of ['', '{}', JSON.stringify(key), JSON.stringify(['0x12']), JSON.stringify([key, 1])]) {
    assert.throws(() => parseRetiredKeys(value), /retired operator keys must be/);
  }
});

test("the names smoke commits to and seals a shared secret as the wallet does, and the operator's key opens it", async () => {
  for (const { account, commitment } of vectors.commitments) {
    assert.equal(await resolverSharedSecretCommitment(sharedSecret, account), commitment);
  }
  // The pinned handover checks that open() reads the layout the wallet seals.
  assert.equal(await open(vectors.handover), vectors.sharedSecret);
  const handover = await sealResolverSharedSecret(vectors.operatorPublicKey, sharedSecret, context);
  assert.notEqual(handover, vectors.handover);
  assert.equal(await open(handover), vectors.sharedSecret);
  await assert.rejects(
    sealResolverSharedSecret('0x1234', sharedSecret, context),
    /an operator public key is 1665 bytes, got 2/,
  );
});
