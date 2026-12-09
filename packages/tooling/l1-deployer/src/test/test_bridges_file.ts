import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { oxideDeployment, readBridgesFile } from '../bridge/bridges_file.js';
import { portalBindings } from '../bridge/prepare_bridge_inputs.js';
import { rootPortalOwner } from '../deployment/prepare_root_inputs.js';

const owner = '0x5ee9e77baa272deeb932edd917ede5457195b1a0';
const ownerChecksummed = '0x5ee9E77BAA272dEEb932EDd917EDE5457195B1a0';
const portal = '0xa9604f4c0f27937d9e8d2534308f104b8f625afd';
const portalChecksummed = '0xa9604F4C0f27937D9e8D2534308F104b8f625afd';

function bridgesFile(listed: { portalOwner: string; portal: string }) {
  const address = (digit: string) => `0x${digit.repeat(40)}`;
  const bytes32 = (digit: string) => `0x${digit.repeat(64)}`;
  return {
    schemaVersion: '5',
    deployments: [
      {
        deploymentId: 'dep-v1',
        label: 'v6.0.0',
        chainId: '11155111',
        rollupVersion: '679261766',
        teeRegistry: address('1'),
        portalFactory: address('2'),
        portalOwner: listed.portalOwner,
        certManager: address('3'),
        nitroValidator: address('4'),
        pcr0: 'a'.repeat(96),
        enclaveUrl: 'https://enclave.example',
        bridges: [
          {
            key: 'dai',
            bridgeId: 'brg-dai-v1',
            deployedAtBlock: '12204593',
            underlying: address('5'),
            underlyingCodeHash: bytes32('6'),
            portal: listed.portal,
            portalCodeHash: bytes32('7'),
            l2Token: bytes32('8'),
            l2TokenImmutables: { maxNoteAmount: '1' },
            proverSubsidy: address('9'),
            firstProverProofSubmitter: address('a'),
            frozenNotesRefundVerifier: address('b'),
            frozenDepositsRefundVerifier: address('c'),
            unprocessedDepositRefundVerifier: address('d'),
            frozenNotesRefundVkSha256: 'e'.repeat(64),
            frozenDepositsRefundVkSha256: 'f'.repeat(64),
            unprocessedDepositRefundVkSha256: '0'.repeat(64),
          },
        ],
      },
    ],
  };
}

function parsed(listed: { portalOwner: string; portal: string }) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bridges-file-'));
  try {
    const file = path.join(directory, 'releases.json');
    writeFileSync(file, JSON.stringify(bridgesFile(listed)));
    return oxideDeployment(readBridgesFile('https://oxide.example/bridges/releases.json', file), 'dep-v1');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const upper = (value: string) => `0x${value.slice(2).toUpperCase()}`;

// Etherplan hashes constructor inputs as strings, so a root variable from the bridges file takes the form that Oxide's
// root recorded: the Portal owner from Oxide's lowercase variable, the Portal from Etherplan's EIP-55 CREATE2 address.
test('the root takes the Portal owner in lowercase and the Portal in EIP-55, whatever case the bridges file lists', () => {
  for (const listed of [
    { portalOwner: ownerChecksummed, portal },
    { portalOwner: owner, portal: portalChecksummed },
    { portalOwner: upper(owner), portal: upper(portal) },
  ]) {
    const deployment = parsed(listed);
    assert.equal(deployment.portalOwner, owner);
    assert.equal(deployment.bridges.dai!.portal, portalChecksummed);
    assert.equal(portalBindings(deployment.bridges).dai!.portal, portalChecksummed);
  }
});

// Oxide's root took the Portal owner from its bridge factory, which recorded the PORTAL_OWNER param as written:
// lowercase on v6-dev and v6-staging, EIP-55 on v6-prod.
test("the root takes the Portal owner in the case of PORTAL_OWNER, and only for the bridges file's owner", () => {
  const previous = process.env.PORTAL_OWNER;
  try {
    for (const param of [owner, ownerChecksummed]) {
      process.env.PORTAL_OWNER = param;
      assert.equal(rootPortalOwner(parsed({ portalOwner: ownerChecksummed, portal }).portalOwner), param);
    }
    process.env.PORTAL_OWNER = `0x${'1'.repeat(40)}`;
    assert.throws(() => rootPortalOwner(owner), /is not the bridges file's Portal owner/);
    delete process.env.PORTAL_OWNER;
    assert.throws(() => rootPortalOwner(owner), /PORTAL_OWNER/);
  } finally {
    if (previous === undefined) delete process.env.PORTAL_OWNER;
    else process.env.PORTAL_OWNER = previous;
  }
});
