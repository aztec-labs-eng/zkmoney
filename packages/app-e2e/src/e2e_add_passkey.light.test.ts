// A passkey addition: passkey A signs an AddPasskey SIPA that adds passkey B. The addition moves the funds to a new L2
// address that commits the passkey set {A, B}. After a freeze, B refunds that address's note.
import { Fr } from '@aztec-labs/aztec.js/fields';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import {
  type PasskeyTestAccountData,
  StubPasskeySigner,
  getPasskeyTestAccountData,
} from '@oxide/deploy-lib/passkey_test_account/index.js';
import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import { findPasskeyTestAccount } from '@oxide/end-to-end/dest/src/test_utils/rollup/passkey_accounts.js';
import { OxidePortalAbi } from '@oxide/l1-contracts';

import { type AddPasskeySipa, buildAddPasskeySipa, findPasskey } from '@obsidion/app-client/add_passkey.js';
import { fetchSipaEvents, notifySipaRecipient } from '@obsidion/app-client/sipa_events.js';
import { NamePortalAbi } from '@obsidion/l1-contracts/abis/NamePortal.js';
import { NameRegistryAbi } from '@obsidion/l1-contracts/abis/NameRegistry.js';
import { getAuthKeys, signK1UserOpHash } from '@obsidion/l1-contracts/account.js';
import { type UserRecordArg, getUserRecord, setUserRecord } from '@obsidion/l1-contracts/account_metadata_registry.js';
import {
  ADD_PASSKEY_SWEEP_FEE,
  defaultForwardingTableFees,
} from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { deployNamePortal } from '@obsidion/l1-contracts/deploy/deploy_name_portal.js';
import { deployOxideAccountFactory } from '@obsidion/l1-contracts/deploy/deploy_oxide_account_factory.js';
import { deployAddPasskeySIPAFactory } from '@obsidion/l1-contracts/deploy/deploy_sipa_factory.js';
import {
  CANONICAL_ENTRY_POINT_V08,
  getAccountNonce,
  getUserOpHash,
  handleOps,
} from '@obsidion/l1-contracts/entrypoint.js';
import { buildR1InstallUserOp } from '@obsidion/l1-contracts/r1_install.js';
import { addPasskeyGasLimit, plainPayoutRelease, withdrawalGasLimit } from '@obsidion/l1-contracts/relay_gas.js';
import { type BackupRotationTuple, buildBackupSweep } from '@obsidion/sdk';
import { type Address, type Hex, type PublicClient, bytesToHex, createPublicClient, getContract, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { addTestForwardingTableRows } from './test_utils/deposit/forwarding_table.js';
import { deployCanonicalEntryPoint } from './test_utils/l1/entry_point.js';
import { FEE_JAR } from './test_utils/l1/l1.js';
import { ENCRYPTED_WALLET_KEY, deployNamedAccount } from './test_utils/l1/named_account.js';
import { passkeySignature } from './test_utils/l1/smart_account.js';
import { DOMAIN_OWNER } from './test_utils/migration/metadata_migration.js';
import type { Portal } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { type RelayExecution, RelayHarness } from './test_utils/relay/relay_harness.js';
import { RESOLVER_OPERATOR_PUBLIC_KEY } from './test_utils/resolver/name_resolution.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';
import { type RoutedEnclave, startRoutedEnclave } from './test_utils/tee/routed_enclave.js';
import { privateR1KeyToPublicKey } from './utils.js';

const TIMEOUT = 900_000;
const AMOUNT = 2000n * 10n ** 18n;
/** What the withdrawal that funds the SIPA pays the fee jar. */
const WITHDRAWAL_FEE = 10n * 10n ** 18n;
const logger = getLogger();

describe('e2e_add_passkey', () => {
  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  let passkeyA: StubPasskeySigner;
  let passkeyB: AddedPasskey;
  let setup: LightRollupSetup;
  let publicClient: PublicClient;
  let portal: Portal;
  let enclave: RoutedEnclave;
  let relay: RelayHarness;
  /** Commits the passkey set {A}. */
  let accountA: PasskeyTestAccountData;
  /** Commits the passkey set {A, B}, with B as its first signer. */
  let accountAB: PasskeyTestAccountData;
  let owner: Address;
  let accountMetadataRegistry: Address;
  let namePortal: Address;
  let accountFactory: Address;
  let addPasskeySIPAFactory: Address;
  let record: UserRecordArg;

  beforeAll(async () => {
    // A passkey test account's first signer is its own passkey.
    accountA = await getPasskeyTestAccountData(Fr.random(), Fr.random());
    passkeyA = accountA.signers[0];
    accountAB = await getPasskeyTestAccountData(Fr.random(), Fr.random(), [passkeyA]);
    passkeyB = { signer: accountAB.signers[0], credentialId: bytesToHex(new Uint8Array(20).fill(0xb1)) };

    setup = await LightRollupSetup.start({ accounts: { passkey: [accountA, accountAB] } });
    const { l1Client, l1ContractAddresses } = setup.context.deployL1ContractsValues;
    publicClient = createPublicClient({
      chain: l1Client.chain,
      transport: http(getL1RpcUrl(setup)),
      ccipRead: false,
    });
    const nameRegistry = setup.nameRegistry.toString() as Address;

    // The relayer gets each release's finalization signature from the enclave whose keys the portal registers.
    enclave = await startRoutedEnclave();
    portal = await new PortalFactory(setup).deployPortal({
      mintAmount: AMOUNT,
      signer: enclave.signer,
      withdrawalFee: { fee: WITHDRAWAL_FEE, beneficiary: FEE_JAR },
    });
    relay = await RelayHarness.start(setup, { enclaveUrl: enclave.url });

    logger.info('Deploying the AddPasskey SIPA factory and listing it in the forwarding table');
    await deployCanonicalEntryPoint(l1Client, publicClient);
    accountFactory = await deployOxideAccountFactory(l1Client, publicClient);
    namePortal = await deployNamePortal(
      l1Client,
      publicClient,
      nameRegistry,
      l1ContractAddresses.registryAddress.toString() as Address,
      accountFactory,
    );
    const forwardingTable = setup.forwardingTable.toString() as Address;
    addPasskeySIPAFactory = await deployAddPasskeySIPAFactory(l1Client, publicClient, {
      accountFactory,
      nameRegistry,
      namePortal,
      forwardingTable,
    });
    await addTestForwardingTableRows(l1Client, publicClient, forwardingTable, {
      rows: [{ token: portal.token.address, portal: portal.portal.address.toString() as Address }],
      fees: defaultForwardingTableFees({ addPasskeySIPAFactory }),
    });

    accountMetadataRegistry = await publicClient.readContract({
      address: nameRegistry,
      abi: NameRegistryAbi,
      functionName: 'accountMetadataRegistry',
    });
    // The suite's L1 account stands in for the registration controller.
    expect(DOMAIN_OWNER.address).toBe(l1Client.account.address);

    logger.info('Funding the first L2 address');
    await portal.depositAndStore(accountA.address, AMOUNT);
    expect(await portal.getPrivateBalance(accountA.address)).toBe(AMOUNT);
  }, TIMEOUT);

  afterAll(async () => {
    await relay?.stop();
    enclave?.stop();
    await setup?.teardown();
  });

  it('adds passkey B, and B refunds the new address', async () => {
    logger.info('1. Creating the L1 account with passkey A');
    await createAccountWithPasskeyA();

    logger.info('2. Adding passkey B');
    await addPasskey({ from: accountA, to: accountAB, add: passkeyB, keysAfter: [passkeyA, passkeyB.signer] });

    logger.info('3. Refunding with passkey B');
    await refundWithPasskeyB();
  });

  /** Deploys `owner` with passkey A, claims a name and points its record to the first L2 address. */
  async function createAccountWithPasskeyA(): Promise<void> {
    const { l1Client, rollupVersion } = setup.context.deployL1ContractsValues;
    const named = await deployNamedAccount(l1Client, publicClient, {
      contracts: { nameRegistry: setup.nameRegistry.toString() as Address, accountFactory },
      domainOwner: DOMAIN_OWNER,
      nonce: 0n,
      name: 'add-passkey.oxide.eth',
    });
    owner = named.owner;
    const nonce = await getAccountNonce(publicClient, CANONICAL_ENTRY_POINT_V08, owner);
    const install = buildR1InstallUserOp(owner, nonce, [
      { key: privateR1KeyToPublicKey(passkeyA.privateScalar), metadata: '0x' },
    ]);
    const installHash = await getUserOpHash(publicClient, CANONICAL_ENTRY_POINT_V08, install);
    install.signature = await signK1UserOpHash(named.bootstrap, installHash);
    await handleOps(l1Client, publicClient, CANONICAL_ENTRY_POINT_V08, [install], l1Client.account.address, {
      waitForReceipt: true,
    });
    expect(await getAuthKeys(publicClient, owner)).toHaveLength(1);

    record = {
      l2Address: accountA.address.toString() as Hex,
      rollupVersion: BigInt(rollupVersion),
      publicKey: RESOLVER_OPERATOR_PUBLIC_KEY.toCoordinates(),
      resolverOperator: l1Client.account.address,
    };
    await setUserRecord(l1Client, publicClient, accountMetadataRegistry, owner, record);
  }

  /**
   * Moves `from` to `to` with an AddPasskey SIPA that passkey A signs. The account ends with `keysAfter`, in order.
   */
  async function addPasskey(args: AddPasskeyChange & { from: PasskeyTestAccountData }): Promise<void> {
    const addition = await buildSipa(args.to, args.add);
    const [amount, balancesBefore] = await Promise.all([portal.getPrivateBalance(args.from.address), readL1Balances()]);
    await withdrawToAddPasskeySipa(args.from, args.to, amount, addition);
    const sweep = await sweepAddPasskeySipa(args.from, addition);
    const deposit = await expectAddedAndDeposited(addition, args, depositOf(amount), balancesBefore, sweep);
    await claimOnL2(args.from, args.to, addition, deposit);
    record = addition.newRecord;
  }

  /** One user operation adds `add` and points the record to `to`. */
  function buildSipa(to: PasskeyTestAccountData, add: AddedPasskey): Promise<AddPasskeySipa> {
    return buildAddPasskeySipa(publicClient, {
      addPasskeySIPAFactory,
      metadataRegistry: accountMetadataRegistry,
      namePortal,
      rollupVersion: BigInt(setup.context.deployL1ContractsValues.rollupVersion),
      owner,
      record,
      recipient: to.address,
      add: {
        passkey: privateR1KeyToPublicKey(add.signer.privateScalar),
        credentialId: add.credentialId,
        encryptedWalletKey: ENCRYPTED_WALLET_KEY,
      },
    });
  }

  /** The token balances that the addition's fees change, and the ETH of the account. */
  async function readL1Balances() {
    const { l1Client } = setup.context.deployL1ContractsValues;
    const [feeJar, beneficiary, ownerEth] = await Promise.all([
      portal.token.read.balanceOf([FEE_JAR.toString()]),
      // The suite's L1 account is the beneficiary of the forwarding table.
      portal.token.read.balanceOf([l1Client.account.address]),
      publicClient.getBalance({ address: owner }),
    ]);
    return { feeJar, beneficiary, ownerEth };
  }

  /**
   * Withdraws `amount` from `from` to the add-passkey SIPA with its notification, and waits until the relayer releases
   * it there.
   */
  async function withdrawToAddPasskeySipa(
    from: PasskeyTestAccountData,
    to: PasskeyTestAccountData,
    amount: bigint,
    addition: AddPasskeySipa,
  ): Promise<void> {
    const chainId = BigInt(setup.context.deployL1ContractsValues.l1Client.chain.id);
    // One L2 tx burns, asks for the release and tells the new address of its SIPA.
    const { receipt, requestId } = await relay.burnWithRelease(
      portal,
      portal.payoutBurn(from.address, EthAddress.fromString(addition.sipa), amount),
      {
        gasLimit: withdrawalGasLimit(plainPayoutRelease({ chainId, token: portal.token.address })),
        feeJar: FEE_JAR,
        also: [
          notifySipaRecipient(portal.contract, to.address, {
            sharedSecretSalt: addition.sharedSecretSalt,
            resweepable: false,
            intentHash: addition.deployArgs.intentHash,
          }),
        ],
      },
    );
    await setup.waitForReceiptProven(receipt);
    await relay.waitForExecution(requestId);
    expect(await portal.token.read.balanceOf([addition.sipa])).toBe(amount - WITHDRAWAL_FEE);
  }

  /**
   * Asks for the sweep that deploys the funded SIPA and runs the operation that passkey A signed, and waits for the
   * relayer.
   */
  async function sweepAddPasskeySipa(from: PasskeyTestAccountData, addition: AddPasskeySipa): Promise<RelayExecution> {
    const { l1Client, rollupVersion } = setup.context.deployL1ContractsValues;
    const forwardingTable = setup.forwardingTable.toString() as Address;
    const token = portal.token.address;
    const tuple: BackupRotationTuple = {
      rollupVersion: BigInt(rollupVersion),
      metadataRegistry: accountMetadataRegistry,
      generation: { addPasskeySIPAFactory, forwardingTable },
      forwardingTable,
      namePortal,
      token,
    };
    const call = await buildBackupSweep(
      publicClient,
      addition,
      passkeySignature(passkeyA.privateScalar, addition.userOpHash),
      tuple,
      FEE_JAR.toString(),
    );
    const { requestId } = await relay.request(from.address, call, {
      gasLimit: addPasskeyGasLimit({ chainId: BigInt(l1Client.chain.id), token }),
    });
    return relay.waitForExecution(requestId);
  }

  /**
   * Checks the account and record after the addition, the name notification, the deposit and the fees. Returns the
   * deposit.
   */
  async function expectAddedAndDeposited(
    addition: AddPasskeySipa,
    change: AddPasskeyChange,
    deposited: bigint,
    balancesBefore: Awaited<ReturnType<typeof readL1Balances>>,
    sweep: RelayExecution,
  ) {
    const notificationTx = await expectAdded(addition, change, balancesBefore.ownerEth);
    const deposit = await expectDeposited(addition.intent.recipientCommitment, deposited);
    expect(deposit.transactionHash).toBe(notificationTx);
    // The relayer's one transaction ran the sweep.
    expect(deposit.transactionHash).toBe(sweep.txHash);
    expect(sweep.relayer).toBe(relay.relayerAddress);
    expect(await portal.token.read.balanceOf([addition.sipa])).toBe(0n);
    // The fee jar takes the withdrawal's fee and the table's beneficiary the sweep's. No call pays the relayer.
    const balances = await readL1Balances();
    expect(balances.feeJar).toBe(balancesBefore.feeJar + WITHDRAWAL_FEE);
    expect(balances.beneficiary).toBe(balancesBefore.beneficiary + ADD_PASSKEY_SWEEP_FEE);
    expect(await portal.token.read.balanceOf([relay.relayerAddress])).toBe(0n);
    return deposit;
  }

  async function expectAdded(addition: AddPasskeySipa, change: AddPasskeyChange, ownerEthBefore: bigint): Promise<Hex> {
    const authKeys = await getAuthKeys(publicClient, owner);
    expect(authKeys.map(({ key }) => key)).toEqual(
      change.keysAfter.map(signer => privateR1KeyToPublicKey(signer.privateScalar)),
    );
    // A new device finds the added passkey and the wallet key encrypted to it by the passkey's credential ID.
    expect(await findPasskey(publicClient, owner, change.add.credentialId)).toEqual({
      index: BigInt(change.keysAfter.indexOf(change.add.signer)),
      passkey: privateR1KeyToPublicKey(change.add.signer.privateScalar),
      encryptedWalletKey: ENCRYPTED_WALLET_KEY,
    });
    // Passkey A keeps the metadata it was installed with.
    expect(authKeys[0].metadata).toBe('0x');
    expect(await getUserRecord(publicClient, accountMetadataRegistry, owner)).toEqual(addition.newRecord);
    expect(await getAccountNonce(publicClient, CANONICAL_ENTRY_POINT_V08, owner)).toBe(addition.intent.nonce + 1n);
    // The account paid no gas for its operation.
    expect(await publicClient.getBalance({ address: owner })).toBe(ownerEthBefore);
    const notified = await getContract({
      address: namePortal,
      abi: NamePortalAbi,
      client: publicClient,
    }).getEvents.NameNotified({ user: owner }, { fromBlock: 0n });
    const toNew = notified.filter(({ args }) => args.l2Recipient === change.to.address.toString());
    expect(toNew).toHaveLength(1);
    return toNew[0].transactionHash;
  }

  async function expectDeposited(recipientCommitment: Hex, deposited: bigint) {
    const deposits = await getContract({
      address: portal.portal.address.toString() as Address,
      abi: OxidePortalAbi,
      client: publicClient,
    }).getEvents.Deposit({ recipientCommitment }, { fromBlock: 0n });
    expect(deposits).toHaveLength(1);
    expect(deposits[0].args.amount).toBe(deposited);
    return deposits[0];
  }

  /** `to` finds the deposit through the SIPA notification, claims it and spends it to itself. */
  async function claimOnL2(
    from: PasskeyTestAccountData,
    to: PasskeyTestAccountData,
    addition: AddPasskeySipa,
    deposit: Awaited<ReturnType<typeof expectDeposited>>,
  ): Promise<void> {
    const amount = deposit.args.amount!;
    const [event] = await fetchSipaEvents(setup.context.wallet, portal.contract.address, to.address);
    expect(event.sharedSecretSalt.equals(addition.sharedSecretSalt)).toBe(true);
    expect(event.intentHash).toBe(addition.deployArgs.intentHash);
    await setup.makeInboxMessageConsumable(Fr.fromString(deposit.args.key!));
    await portal.storeDeposit(to.address, amount, event.sharedSecretSalt, deposit.args.index!);
    // The spend leaves a note for the frozen-notes refund to take.
    const anchor = await portal.transfer(to.address, to.address, amount);
    await setup.waitForReceiptProven(anchor);
    expect(await portal.getPrivateBalance(to.address)).toBe(amount);
    expect(await portal.getPrivateBalance(from.address)).toBe(0n);
  }

  /** Freezes the portal, and passkey B refunds the new address's note. */
  async function refundWithPasskeyB(): Promise<void> {
    await portal.freeze();
    // The addition of B takes the withdrawal fee and the sweep fee.
    const refunded = depositOf(AMOUNT);
    const notesToRefund = await portal.refundableFrozenNotes(accountAB.address);
    expect(notesToRefund).toHaveLength(1);
    expect(notesToRefund[0].amount.toBigInt()).toBe(refunded);
    const { signer } = findPasskeyTestAccount(setup.fundedAccounts, accountAB.address).account;
    expect(signer.kind === 'passkey' && signer.passkeySigner.publicKey).toEqual(passkeyB.signer.publicKey);
    const l1Recipient = EthAddress.fromString(privateKeyToAccount(generatePrivateKey()).address);
    await portal.refundFrozenNotes({ owner: accountAB.address, l1Recipient, notesToRefund });
    expect(await portal.getPublicTokenBalance(l1Recipient)).toBe(refunded);
  }
});

/**
 * What an address deposits after a passkey addition withdraws `amount` from it: the withdrawal fee and the sweep fee
 * go.
 */
function depositOf(amount: bigint): bigint {
  return amount - WITHDRAWAL_FEE - ADD_PASSKEY_SWEEP_FEE;
}

/** A passkey that an addition adds, with its stand-in WebAuthn credential ID. */
type AddedPasskey = { signer: StubPasskeySigner; credentialId: Hex };

/** A passkey addition's target address, the passkey it adds, and the account's keys after it. */
type AddPasskeyChange = {
  to: PasskeyTestAccountData;
  add: AddedPasskey;
  keysAfter: StubPasskeySigner[];
};
