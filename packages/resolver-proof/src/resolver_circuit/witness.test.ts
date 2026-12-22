import type { InputMap } from '@aztec-foundation/noir-noir_js';
import { Fr } from '@aztec-labs/foundation/curves/bn254';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { AztecAddress } from '@aztec-labs/stdlib/aztec-address';

import { describe, expect, it } from 'vitest';

import { buildResolutionNoirInput } from './noir_input.js';
import { generateWitness } from './witness.js';

// The native solver is the `noir-execute` binary from a noir release: ci-jest.yml installs it with
// scripts/install-noir-execute.sh and the resolver-service image bakes it. Without this variable the native leg skips.
const noirExecuteBinaryPath = process.env.OXIDE_TEST_NOIR_EXECUTE_BINARY_PATH;

function inputMap(nonce = 3): InputMap {
  return buildResolutionNoirInput({
    day: 20_000,
    nonce,
    sharedSecret: new Fr(7n),
    account: EthAddress.fromString(`0x${'22'.repeat(20)}`),
    userL2Address: AztecAddress.fromStringUnsafe(`0x${'11'.repeat(32)}`),
  }) as InputMap;
}

describe('witness generation', () => {
  it('reports an unusable noir-execute binary rather than falling back to wasm', async () => {
    await expect(generateWitness(inputMap(), '/nonexistent/noir-execute')).rejects.toThrow(
      'could not run noir-execute',
    );
  });

  // /usr/bin/false exists on Linux and macOS, the platforms this suite runs on.
  it('reports a solver that exits without a witness rather than falling back to wasm', async () => {
    await expect(generateWitness(inputMap(), '/usr/bin/false')).rejects.toThrow('noir-execute exited with 1');
  });

  const itNative = noirExecuteBinaryPath ? it : it.skip;
  itNative('solves natively to the same witness as wasm, byte for byte', async () => {
    const inputs = inputMap();
    const [wasm, native] = await Promise.all([generateWitness(inputs), generateWitness(inputs, noirExecuteBinaryPath)]);
    expect(native.equals(wasm)).toBe(true);
  });

  itNative('reports a failed circuit assertion', async () => {
    await expect(generateWitness(inputMap(1_000_000), noirExecuteBinaryPath)).rejects.toThrow(
      /noir-execute exited with 1: [\s\S]*Failed assertion/,
    );
  });
});
