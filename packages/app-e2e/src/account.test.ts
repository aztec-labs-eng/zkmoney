import {
  type Call,
  type R1PublicKeyArg,
  deployAccount,
  encodeAccountInitCode,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeSetData,
  getAccountData,
  getAuthKeys,
  getBootstrapOwner,
  predictAccountAddress,
  predictAccountAddressLocally,
  signK1UserOpHash,
} from '@obsidion/l1-contracts/account.js';
import { deployOxideAccountFactory } from '@obsidion/l1-contracts/deploy/deploy_oxide_account_factory.js';
import { deployOxidePaymaster } from '@obsidion/l1-contracts/deploy/deploy_oxide_paymaster.js';
import {
  CANONICAL_ENTRY_POINT_V08,
  type PackedUserOperation,
  buildUserOp,
  getAccountNonce,
  getUserOpHash,
  handleOps,
} from '@obsidion/l1-contracts/entrypoint.js';
import {
  encodeOxidePaymasterData,
  fundPaymaster,
  getPaymasterDeposit,
  getPaymasterHash,
  packPaymasterAndData,
} from '@obsidion/l1-contracts/paymaster.js';
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  keccak256,
  parseEther,
  stringToHex,
  toBytes,
} from 'viem';
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type L1Chain, startL1Chain } from './test_utils/l1/chain.js';
import { deployCanonicalEntryPoint } from './test_utils/l1/entry_point.js';
import { BOOTSTRAP_PRIVATE_KEY, DEPLOYER_PRIVATE_KEY, passkeySignature } from './test_utils/l1/smart_account.js';
import { P256_N, hashToScalar, privateR1KeyToPublicKey } from './utils.js';

const SPONSOR_PRIVATE_KEY = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a';
describe('account e2e', () => {
  let deployer: PrivateKeyAccount;
  let bootstrap: PrivateKeyAccount;
  let sponsor: PrivateKeyAccount;
  let publicClient: PublicClient;
  let deployerWallet: WalletClient;
  let chain: L1Chain;

  beforeAll(async () => {
    chain = await startL1Chain({ hardfork: 'osaka' });
  });

  afterAll(async () => {
    await chain?.stop();
  });

  beforeEach(() => {
    deployer = privateKeyToAccount(DEPLOYER_PRIVATE_KEY);
    bootstrap = privateKeyToAccount(BOOTSTRAP_PRIVATE_KEY);
    sponsor = privateKeyToAccount(SPONSOR_PRIVATE_KEY);
    publicClient = chain.publicClient;
    deployerWallet = chain.walletFor(deployer);
  });

  function k1Sign(userOpHash: Hex): Promise<Hex> {
    return signK1UserOpHash(bootstrap, userOpHash);
  }

  function r1Sign(r1Scalar: bigint): (userOpHash: Hex) => Hex {
    return userOpHash => passkeySignature(r1Scalar, userOpHash);
  }

  function addAuthKeyCall(account: Address, key: R1PublicKeyArg): Call {
    return { target: account, value: 0n, data: encodeAddAuthKey(key, '0x') };
  }

  async function buildOp(
    account: Address,
    calls: Call[],
    signUserOpHash: (userOpHash: Hex) => Hex | Promise<Hex>,
  ): Promise<PackedUserOperation> {
    const nonce = await getAccountNonce(publicClient, CANONICAL_ENTRY_POINT_V08, account);
    const userOp = buildUserOp({ sender: account, nonce, callData: encodeExecuteBatch(calls) });
    userOp.signature = await signUserOpHash(await getUserOpHash(publicClient, CANONICAL_ENTRY_POINT_V08, userOp));
    return userOp;
  }

  async function deployAndInstallR1Key(factory: Address, r1Key: R1PublicKeyArg, paymaster?: Address): Promise<Address> {
    const { account } = await deployAccount(deployerWallet, publicClient, factory, bootstrap.address, {
      waitForReceipt: true,
    });
    let userOp: PackedUserOperation;
    if (paymaster) {
      userOp = await buildSponsoredOp(account, paymaster, sponsor, [addAuthKeyCall(account, r1Key)], k1Sign);
    } else {
      await publicClient.waitForTransactionReceipt({
        hash: await deployerWallet.sendTransaction({ to: account, value: parseEther('1') } as any),
      });
      userOp = await buildOp(account, [addAuthKeyCall(account, r1Key)], k1Sign);
    }
    await handleOps(deployerWallet, publicClient, CANONICAL_ENTRY_POINT_V08, [userOp], deployer.address, {
      waitForReceipt: true,
    });
    return account;
  }

  async function deployFundedPaymaster(): Promise<Address> {
    const paymaster = await deployOxidePaymaster(
      deployerWallet,
      publicClient,
      CANONICAL_ENTRY_POINT_V08,
      sponsor.address,
      deployer.address,
    );
    await fundPaymaster(deployerWallet, publicClient, paymaster, parseEther('1'));
    return paymaster;
  }

  async function buildSponsoredOp(
    account: Address,
    paymaster: Address,
    signer: PrivateKeyAccount,
    calls: Call[],
    signUserOpHash: (userOpHash: Hex) => Hex | Promise<Hex>,
    initCode?: Hex,
  ): Promise<PackedUserOperation> {
    const callData = encodeExecuteBatch(calls);
    const nonce = await getAccountNonce(publicClient, CANONICAL_ENTRY_POINT_V08, account);

    const validUntil = 0n;
    const validAfter = 0n;
    const pmGas = { ver: 100_000n, post: 50_000n };

    const userOp = buildUserOp({
      sender: account,
      nonce,
      callData,
      initCode,
      paymasterAndData: packPaymasterAndData(
        paymaster,
        pmGas.ver,
        pmGas.post,
        encodeOxidePaymasterData(validUntil, validAfter),
      ),
    });

    const sponsorSig = await signer.signMessage({
      message: { raw: await getPaymasterHash(publicClient, paymaster, userOp, validUntil, validAfter) },
    });
    userOp.paymasterAndData = packPaymasterAndData(
      paymaster,
      pmGas.ver,
      pmGas.post,
      encodeOxidePaymasterData(validUntil, validAfter, sponsorSig),
    );

    userOp.signature = await signUserOpHash(await getUserOpHash(publicClient, CANONICAL_ENTRY_POINT_V08, userOp));
    return userOp;
  }

  function buildSponsoredAddKeyOp(
    account: Address,
    paymaster: Address,
    r1Scalar: bigint,
    signer: PrivateKeyAccount,
  ): Promise<PackedUserOperation> {
    const backupKey = privateR1KeyToPublicKey(hashToScalar('account-r1-sponsored', P256_N));
    return buildSponsoredOp(account, paymaster, signer, [addAuthKeyCall(account, backupKey)], r1Sign(r1Scalar));
  }

  test('deploys an account at its deterministic address with no r1 keys', async () => {
    const factory = await deployOxideAccountFactory(deployerWallet, publicClient);
    const predicted = await predictAccountAddress(publicClient, factory, bootstrap.address);
    const { account } = await deployAccount(deployerWallet, publicClient, factory, bootstrap.address, {
      waitForReceipt: true,
    });

    expect(account.toLowerCase()).toBe(predicted.toLowerCase());
    expect(predictAccountAddressLocally(factory, bootstrap.address).toLowerCase()).toBe(predicted.toLowerCase());
    expect((await getBootstrapOwner(publicClient, account)).toLowerCase()).toBe(bootstrap.address.toLowerCase());
    expect((await getAuthKeys(publicClient, account)).length).toBe(0);
  });

  test('k1 key signs UserOps until the first r1 key is installed, then stops validating', async () => {
    await deployCanonicalEntryPoint(deployerWallet, publicClient);
    const factory = await deployOxideAccountFactory(deployerWallet, publicClient);
    const r1Scalar = hashToScalar('account-r1', P256_N);

    const account = await deployAndInstallR1Key(factory, privateR1KeyToPublicKey(r1Scalar));
    expect((await getAuthKeys(publicClient, account)).length).toBe(1);

    const backupKey = privateR1KeyToPublicKey(hashToScalar('account-r1-backup', P256_N));
    const k1Op = await buildOp(account, [addAuthKeyCall(account, backupKey)], k1Sign);
    await expect(
      handleOps(deployerWallet, publicClient, CANONICAL_ENTRY_POINT_V08, [k1Op], deployer.address),
    ).rejects.toThrow();

    const r1Op = await buildOp(account, [addAuthKeyCall(account, backupKey)], r1Sign(r1Scalar));
    await handleOps(deployerWallet, publicClient, CANONICAL_ENTRY_POINT_V08, [r1Op], deployer.address, {
      waitForReceipt: true,
    });
    expect((await getAuthKeys(publicClient, account)).length).toBe(2);
  });

  test('stores arbitrary KV data through a k1-signed sponsored UserOp', async () => {
    await deployCanonicalEntryPoint(deployerWallet, publicClient);
    const factory = await deployOxideAccountFactory(deployerWallet, publicClient);
    const paymaster = await deployFundedPaymaster();
    const { account } = await deployAccount(deployerWallet, publicClient, factory, bootstrap.address, {
      waitForReceipt: true,
    });

    const key = keccak256(toBytes('xmtp'));
    const value = stringToHex('alice.xmtp.example');
    const userOp = await buildSponsoredOp(
      account,
      paymaster,
      sponsor,
      [{ target: account, value: 0n, data: encodeSetData(key, value) }],
      k1Sign,
    );
    await handleOps(deployerWallet, publicClient, CANONICAL_ENTRY_POINT_V08, [userOp], deployer.address, {
      waitForReceipt: true,
    });

    expect(await getAccountData(publicClient, account, key)).toBe(value);
    expect(await getAccountData(publicClient, account, keccak256(toBytes('unset')))).toBe('0x');
  });

  test('deploys the account and installs the r1 key in a single sponsored UserOp via initCode', async () => {
    await deployCanonicalEntryPoint(deployerWallet, publicClient);
    const factory = await deployOxideAccountFactory(deployerWallet, publicClient);
    const paymaster = await deployFundedPaymaster();
    const r1Scalar = hashToScalar('account-r1', P256_N);
    const r1Key = privateR1KeyToPublicKey(r1Scalar);

    const account = predictAccountAddressLocally(factory, bootstrap.address);
    expect(await publicClient.getCode({ address: account })).toBeUndefined();

    const userOp = await buildSponsoredOp(
      account,
      paymaster,
      sponsor,
      [addAuthKeyCall(account, r1Key)],
      k1Sign,
      encodeAccountInitCode(factory, bootstrap.address),
    );
    await handleOps(deployerWallet, publicClient, CANONICAL_ENTRY_POINT_V08, [userOp], deployer.address, {
      waitForReceipt: true,
    });

    expect((await getBootstrapOwner(publicClient, account)).toLowerCase()).toBe(bootstrap.address.toLowerCase());
    expect((await getAuthKeys(publicClient, account)).length).toBe(1);
    expect(await publicClient.getBalance({ address: account })).toBe(0n);

    const backupKey = privateR1KeyToPublicKey(hashToScalar('account-r1-backup', P256_N));
    const r1Op = await buildSponsoredOp(
      account,
      paymaster,
      sponsor,
      [addAuthKeyCall(account, backupKey)],
      r1Sign(r1Scalar),
    );
    await handleOps(deployerWallet, publicClient, CANONICAL_ENTRY_POINT_V08, [r1Op], deployer.address, {
      waitForReceipt: true,
    });
    expect((await getAuthKeys(publicClient, account)).length).toBe(2);
  });

  test('sponsors UserOps via a verifying paymaster while the account holds no balance', async () => {
    await deployCanonicalEntryPoint(deployerWallet, publicClient);
    const factory = await deployOxideAccountFactory(deployerWallet, publicClient);
    const paymaster = await deployFundedPaymaster();
    const r1Scalar = hashToScalar('account-r1', P256_N);
    const account = await deployAndInstallR1Key(factory, privateR1KeyToPublicKey(r1Scalar), paymaster);

    expect((await getAuthKeys(publicClient, account)).length).toBe(1);
    expect(await publicClient.getBalance({ address: account })).toBe(0n);

    const userOp = await buildSponsoredAddKeyOp(account, paymaster, r1Scalar, sponsor);
    const depositBefore = await getPaymasterDeposit(publicClient, CANONICAL_ENTRY_POINT_V08, paymaster);
    await handleOps(deployerWallet, publicClient, CANONICAL_ENTRY_POINT_V08, [userOp], deployer.address, {
      waitForReceipt: true,
    });

    expect((await getAuthKeys(publicClient, account)).length).toBe(2);
    expect(await publicClient.getBalance({ address: account })).toBe(0n);
    expect(await getPaymasterDeposit(publicClient, CANONICAL_ENTRY_POINT_V08, paymaster)).toBeLessThan(depositBefore);
  });

  test('relays a sponsored arbitrary call to another address after the r1 handover', async () => {
    await deployCanonicalEntryPoint(deployerWallet, publicClient);
    const factory = await deployOxideAccountFactory(deployerWallet, publicClient);
    const paymaster = await deployFundedPaymaster();
    const r1Scalar = hashToScalar('account-r1', P256_N);
    const account = await deployAndInstallR1Key(factory, privateR1KeyToPublicKey(r1Scalar), paymaster);

    const recipient = privateKeyToAccount(`0x${'11'.repeat(32)}`).address;
    const value = parseEther('0.5');
    await publicClient.waitForTransactionReceipt({
      hash: await deployerWallet.sendTransaction({ to: account, value } as any),
    });
    expect(await publicClient.getBalance({ address: recipient })).toBe(0n);

    const userOp = await buildSponsoredOp(
      account,
      paymaster,
      sponsor,
      [{ target: recipient, value, data: '0x' }],
      r1Sign(r1Scalar),
    );
    await handleOps(deployerWallet, publicClient, CANONICAL_ENTRY_POINT_V08, [userOp], deployer.address, {
      waitForReceipt: true,
    });

    expect(await publicClient.getBalance({ address: recipient })).toBe(value);
    expect(await publicClient.getBalance({ address: account })).toBe(0n);
  });

  test('rejects a UserOp the paymaster signer did not authorize', async () => {
    await deployCanonicalEntryPoint(deployerWallet, publicClient);
    const factory = await deployOxideAccountFactory(deployerWallet, publicClient);
    const r1Scalar = hashToScalar('account-r1', P256_N);
    const account = await deployAndInstallR1Key(factory, privateR1KeyToPublicKey(r1Scalar));
    const paymaster = await deployFundedPaymaster();

    const userOp = await buildSponsoredAddKeyOp(account, paymaster, r1Scalar, deployer);

    await expect(
      handleOps(deployerWallet, publicClient, CANONICAL_ENTRY_POINT_V08, [userOp], deployer.address),
    ).rejects.toThrow();
  });
});
