import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SchnorrAccountContract, SchnorrInitializerlessAccountContract } from '@aztec-labs/accounts-6.0.0/schnorr';
import { Fq } from '@aztec-labs/aztec.js/fields';
import { getContractClassFromArtifact } from '@aztec-labs/stdlib/contract';

// The classes the operator accounts were created with. Another class moves every operator address.
test('operator accounts keep their 6.0.0 classes', async () => {
  const key = new Fq(1n);
  const classId = async (contract: SchnorrAccountContract | SchnorrInitializerlessAccountContract) =>
    (await getContractClassFromArtifact(await contract.getContractArtifact())).id.toString();

  assert.equal(
    await classId(new SchnorrAccountContract(key)),
    '0x2f7d07db78643da21eefb63ee07d28d1cc23dd86ec9b3a9fa29323bf17269d15',
  );
  assert.equal(
    await classId(new SchnorrInitializerlessAccountContract(key)),
    '0x222287bfcd04411264393983dd8d01ca5ea9ae305d1a10a1e6d8deef7f17659b',
  );
});
