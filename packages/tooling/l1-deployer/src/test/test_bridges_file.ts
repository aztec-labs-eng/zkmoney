import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { oxideDeployment, readBridgesFile } from '../bridge/bridges_file.js';
import { portalBindings } from '../bridge/prepare_bridge_inputs.js';
import { type ComposeRequest, buildEntry, resolveRecords } from '../composer/compose_deployment.js';
import { rootPortalOwner } from '../deployment/prepare_root_inputs.js';
import { addBridge, hex, memoryStore, portal as recordedPortal, token } from './fixtures.js';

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

function read(value: unknown) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bridges-file-'));
  try {
    const file = path.join(directory, 'releases.json');
    writeFileSync(file, JSON.stringify(value));
    return readBridgesFile('https://oxide.example/bridges/releases.json', file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function parsed(listed: { portalOwner: string; portal: string }) {
  return oxideDeployment(read(bridgesFile(listed)), 'dep-v1');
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

// The dai bridge of the fixtures' catalog as the bridges file lists it, with `verification` when given.
function listingFixtureBridge(verification?: unknown) {
  const value = bridgesFile({ portalOwner: owner, portal: recordedPortal });
  const deployment = value.deployments[0]!;
  Object.assign(deployment, { teeRegistry: hex('7', 40), portalFactory: hex('6', 40) });
  Object.assign(deployment.bridges[0]!, {
    portalCodeHash: hex('1', 64),
    l2Token: token,
    ...(verification === undefined ? {} : { verification }),
  });
  return read(value);
}

test("the app entry carries a bridge's verification from the bridges file, and a malformed one stops the compose", () => {
  const store = memoryStore();
  const request: ComposeRequest = {
    deploymentId: 'dep-zkm1',
    deploymentType: 'oxide-app',
    bridges: [{ key: 'dai', ref: addBridge(store, 'brg-dai-v1').ref }],
  };
  const compose = (verification?: unknown) =>
    buildEntry(
      resolveRecords(request, store, { bridgesFile: () => listingFixtureBridge(verification) }),
      { warnings: [] },
      { gitSha: 'a'.repeat(40), deployedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    ).bridges[0]!;
  const verification = {
    depositAuth: hex('3', 64),
    tiers: [
      {
        tier: 0,
        credentials: hex('4', 64),
        policyId: (2n ** 128n - 1n).toString(),
        depositLimit: '20000000000000000000000',
      },
    ],
  };
  assert.deepEqual(compose(verification).verification, verification);
  assert.ok(!('verification' in compose()));
  const numbered = { ...verification, tiers: [{ ...verification.tiers[0]!, policyId: 0 }] };
  assert.equal(compose(numbered).verification?.tiers[0]?.policyId, '0');
  const tier = verification.tiers[0]!;
  for (const [malformed, message] of [
    [{ ...verification, depositAuth: hex('0', 64) }, /depositAuth is zero/],
    [{ ...verification, tiers: [] }, /tiers must be a non-empty list/],
    [{ ...verification, tiers: [{ ...tier, tier: -1 }] }, /tiers\[0\]\.tier must be a non-negative integer/],
    [
      { ...verification, tiers: [{ ...tier, policyId: (2n ** 128n).toString() }] },
      /tiers\[0\]\.policyId must be a decimal integer/,
    ],
    [{ ...verification, tiers: [{ ...tier, credentials: hex('0', 64) }] }, /credentials is zero/],
    [{ ...verification, tiers: [{ ...tier, depositLimit: '0' }] }, /depositLimit/],
  ] as [unknown, RegExp][])
    assert.throws(() => compose(malformed), message);
});
