import { describe, expect, it } from 'vitest';
import { recoverMessageAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import {
  LinkSipaAction,
  linkSipaClaimDigest,
  predictLinkSipaAddressLocally,
  signLinkSipaClaim,
  type LinkSipaClaim,
} from './link_sipa.js';

// The expected values are what a LinkSIPAFactory deployed at `factory` on anvil (chain 31337) returned.
const factory = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const link = '0x74Ac0d51761AB184E05F1E1E50a56ABc76ac550f';
const claim: LinkSipaClaim = {
  token: '0x3333333333333333333333333333333333333333',
  action: LinkSipaAction.PortalDeposit,
  target: '0x4444444444444444444444444444444444444444',
  recipientCommitment: '0x0000000000000000000000000000000000000000000000000000000000000005',
  relayerTip: 250000000000000000n,
};

describe('link SIPA', () => {
  it('predicts the address that the factory predicts', () => {
    const args = {
      linkKey: '0x1111111111111111111111111111111111111111',
      funder: '0x2222222222222222222222222222222222222222',
      expiry: 1900000000n,
    } as const;

    expect(predictLinkSipaAddressLocally(factory, args)).toBe(link);
  });

  it('computes the claim digest that the link SIPA computes', () => {
    expect(linkSipaClaimDigest(link, 31337n, claim)).toBe(
      '0x83c7c41fcb2e042c9e9570bd5dc417c4921f843ea54f740eaee957141e12c804',
    );
  });

  it('signs the digest as a message of the link key', async () => {
    const linkKey = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';

    const signature = await signLinkSipaClaim(linkKey, link, 31337n, claim);

    const signer = await recoverMessageAddress({
      message: { raw: linkSipaClaimDigest(link, 31337n, claim) },
      signature,
    });
    expect(signer).toBe(privateKeyToAccount(linkKey).address);
  });
});
