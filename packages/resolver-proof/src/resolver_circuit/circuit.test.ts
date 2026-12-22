import { type InputMap, Noir } from '@aztec-foundation/noir-noir_js';
import { poseidon2HashWithSeparator } from '@aztec-labs/foundation/crypto/poseidon';
import { Fr } from '@aztec-labs/foundation/curves/bn254';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { DomainSeparator } from '@aztec-labs/constants';
import { AztecAddress } from '@aztec-labs/stdlib/aztec-address';

import { deriveSharedSecretSalt, deriveSharedSecretCommitment } from '@obsidion/l1-contracts/resolver_shared_secret.js';

import { describe, expect, it } from 'vitest';

import { ResolverCircuit } from './artifact.js';
import { buildResolutionNoirInput } from './noir_input.js';

// The pinned circuit and @obsidion/l1-contracts/resolver_shared_secret.js must derive the same values: the gateway proves with
// the one, and the wallet scans and Resolver.sol predicts with the other.
describe('the pinned resolver circuit', () => {
  it.each([
    { day: 20_443, nonce: 0 },
    { day: 20_444, nonce: 999_999 },
  ])('returns the TypeScript derivations for day $day, nonce $nonce', async ({ day, nonce }) => {
    const sharedSecret = new Fr(0x2f0c6fbf3c5e7d8a91b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718n);
    const account = EthAddress.fromString('0x1111111111111111111111111111111111111111');
    const userL2Address = AztecAddress.fromStringUnsafe(`0x${'0e'.repeat(32)}`);
    const input = buildResolutionNoirInput({ day, nonce, sharedSecret, account, userL2Address }) as InputMap;

    const { returnValue } = await new Noir(ResolverCircuit).execute(input);
    const out = returnValue as Record<string, unknown>;
    const field = (value: unknown) => Fr.fromHexString(value as string).toString();

    const salt = await deriveSharedSecretSalt(sharedSecret, account.toString(), day, nonce);
    expect(field(out.shared_secret_salt)).toBe(salt.toString());
    expect(field(out.shared_secret_commitment)).toBe((await deriveSharedSecretCommitment(sharedSecret, account.toString())).toString());
    expect(field(out.recipient_commitment)).toBe(
      (await poseidon2HashWithSeparator([salt, userL2Address.toField()], DomainSeparator.SECRET_HASH)).toString(),
    );
    expect(out).toMatchObject({
      account: { inner: expect.any(String) },
      user_l2_address: { inner: expect.any(String) },
    });
    expect(field((out.account as { inner: string }).inner)).toBe(account.toField().toString());
    expect(Number(BigInt(out.day as string))).toBe(day);
  });

  it('refuses a nonce at MAX_NONCE', async () => {
    const input = buildResolutionNoirInput({
      day: 20_443,
      nonce: 1_000_000,
      sharedSecret: new Fr(1n),
      account: EthAddress.ZERO,
      userL2Address: AztecAddress.ZERO,
    }) as InputMap;
    await expect(new Noir(ResolverCircuit).execute(input)).rejects.toThrow(/nonce out of range/);
  });
});
