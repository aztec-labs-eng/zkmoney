// The registration SIPA rebuilds the R1 install UserOp at sweep time, so the limits that `@obsidion/l1-contracts` signs
// under must be the deployed ones.
import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';

import { R1_INSTALL_GAS, readR1InstallGas } from '@obsidion/l1-contracts/r1_install.js';
import { readSIPAImplementation } from '@obsidion/l1-contracts/sipa_factory.js';
import { type Address, type PublicClient, createPublicClient, http } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';

const TIMEOUT = 600_000;

describe('e2e_registration_sipa', () => {
  let rollupSetup: LightRollupSetup;
  let publicClient: PublicClient;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start();
    const { l1Client } = rollupSetup.context.deployL1ContractsValues;
    publicClient = createPublicClient({
      chain: l1Client.chain,
      transport: http(getL1RpcUrl(rollupSetup)),
      ccipRead: false,
    });
  }, TIMEOUT);

  afterAll(() => rollupSetup?.teardown());

  it('mirrors the registration SIPA r1 install gas constants', async () => {
    const implementation = await readSIPAImplementation(
      publicClient,
      rollupSetup.registrationSIPAFactory.toString() as Address,
    );
    expect(await readR1InstallGas(publicClient, implementation)).toEqual(R1_INSTALL_GAS);
  });
});
