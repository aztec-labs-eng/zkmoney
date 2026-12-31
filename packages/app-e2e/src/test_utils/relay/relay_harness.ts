// aztec-relay on a suite's rollup: its L1 contracts, its RelayLedger and its relayer. An L2 account asks for an L1 call
// on the ledger as an app, and the relayer runs the call through the RelayExecutor, as production's does.
import { FeeAssetHandlerAbi } from '@aztec-foundation/l1-artifacts/FeeAssetHandlerAbi';
import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import type { ContractFunctionInteraction } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { retryUntil } from '@aztec-labs/foundation/retry';
import type { TxHash, TxReceipt } from '@aztec-labs/stdlib/tx';

import {
  OxideWithdrawerAbi,
  OxideWithdrawerBytecode,
  ProofTimestamperAbi,
  ProofTimestamperBytecode,
  RelayExecutorAbi,
  RelayExecutorBytecode,
  RelayVaultAbi,
  RelayVaultBytecode,
} from '@aztec-relay/l1-contracts';
import { createOxide } from '@aztec-relay/oxide';
import { type RelayRequestParams, toRequestRelayCall } from '@aztec-relay/relay-lib';
import { PublicSubmitter, Relayer } from '@aztec-relay/relayer';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import type { WithdrawOperation } from '@oxide/oxide-client/l2_operations.js';
import { buildSimulationFinalizationData } from '@oxide/oxide-client/submitted_withdrawal.js';
import type { WithdrawalFinalizationData } from '@oxide/oxide-lib/withdrawal_finalization_data.js';

import { RelayLedgerContract, getRelayLedgerArtifact } from '@obsidion/contracts';
import type { L1Call } from '@obsidion/l1-contracts/l1_call.js';
import {
  type ReleaseDeployment,
  buildRelayParams,
  claimBaseFee,
  identifyRelayRequest,
  priceRelay,
  readRelayQuote,
  relayDeadline,
  withdrawalReleaseCall,
  withdrawalReleaseMessage,
} from '@obsidion/sdk';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Abi,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type Transport,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  erc20Abi,
  getContractAddress,
  http,
  isAddressEqual,
  parseEventLogs,
  zeroAddress,
} from 'viem';
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { L1_POLLING_INTERVAL_MS } from '../l1/chain.js';
import type { Portal } from '../portal/portal.js';
import type { AppRollupRoot } from '../rollup/rollup_setup.js';

/** What a request offers beyond its price. */
export interface RelayTerms {
  /** The gas limit of the call. */
  gasLimit: bigint;
  /** The L2-to-L1 message that the call consumes, and the tx that sent it when that is not the request's own. */
  precondition?: { message: Hex; tx?: TxHash };
}

/** A request that an L2 tx made on the ledger. */
export interface RequestedRelay {
  /** The key of the request's receipt on the RelayExecutor. */
  requestId: Hex;
  /** The receipt of the L2 tx that made the request. */
  receipt: TxReceipt;
}

/** What a burn's release request names. */
export interface ReleaseTerms {
  /** The gas limit of the release. */
  gasLimit: bigint;
  /** Takes the relayer tip that the burn offers. */
  feeJar: EthAddress;
  /** Calls that ride the burn's tx, outside the enclave's signature. */
  also?: ContractFunctionInteraction[];
}

/** The L1 transaction in which the relayer ran a request. */
export interface RelayExecution {
  relayer: Address;
  txHash: Hex;
  /** The gas that the request's call used, of its gas limit. */
  callGas: bigint;
}

/** How long a request may wait for the relayer, in seconds. A call that reverts runs again after a backoff. */
const EXECUTION_TIMEOUT_S = 180;

export class RelayHarness {
  private relayer: Relayer;

  private constructor(
    private readonly rollupSetup: AppRollupRoot,
    private readonly l1: PublicClient<Transport, Chain>,
    /** The harness's own L1 account, which deploys aztec-relay's contracts and deposits in the vault. */
    private readonly l1Wallet: WalletClient<Transport, Chain, PrivateKeyAccount>,
    private readonly relayerAccount: PrivateKeyAccount,
    private readonly enclaveUrl: string | undefined,
    private readonly stateDir: string,
    readonly ledger: RelayLedgerContract,
    readonly executor: Address,
    readonly vault: Address,
    /** aztec-relay's `OxideWithdrawer`, the target of every release. */
    readonly withdrawer: Address,
  ) {
    this.relayer = this.newRelayer();
  }

  /**
   * Deploys aztec-relay's contracts on the rollup of `rollupSetup` and builds its relayer. With `enclaveUrl`, the
   * relayer gets the finalization signature of each release from that enclave.
   */
  static async start(rollupSetup: AppRollupRoot, { enclaveUrl }: { enclaveUrl?: string } = {}): Promise<RelayHarness> {
    const { accounts, cheatCodes, deployL1ContractsValues, wallet } = rollupSetup.context;
    const { chain } = deployL1ContractsValues.l1Client;
    const transport = http(getL1RpcUrl(rollupSetup));
    const l1 = createPublicClient({ chain, transport, pollingInterval: L1_POLLING_INTERVAL_MS });
    // Accounts of the harness's own, so no other sender moves their nonces: the vault's address comes from its
    // deployer's nonce.
    const l1Wallet = createWalletClient({ account: privateKeyToAccount(generatePrivateKey()), chain, transport });
    const relayerAccount = privateKeyToAccount(generatePrivateKey());
    for (const { address } of [l1Wallet.account, relayerAccount]) {
      await cheatCodes.eth.setBalance(EthAddress.fromString(address), 100n * 10n ** 18n);
    }
    const deploy = async (abi: Abi, bytecode: Hex, args: unknown[] = []): Promise<Address> => {
      const receipt = await mined(l1, await l1Wallet.deployContract({ abi, bytecode, args }));
      if (!receipt.contractAddress) {
        throw new Error(`L1 deploy ${receipt.transactionHash} created no contract`);
      }
      return receipt.contractAddress;
    };
    const rollup = deployL1ContractsValues.l1ContractAddresses.rollupAddress.toString();
    const executor = await deploy(RelayExecutorAbi, RelayExecutorBytecode, [rollup]);
    const timestamper = await deploy(ProofTimestamperAbi, ProofTimestamperBytecode, [rollup]);
    const withdrawer = await deploy(OxideWithdrawerAbi, OxideWithdrawerBytecode);

    // The ledger's address commits to the vault, and the vault's constructor takes the ledger, so the vault's address
    // comes from its deployer's nonce.
    const vault = getContractAddress({
      from: l1Wallet.account.address,
      nonce: BigInt(await l1.getTransactionCount({ address: l1Wallet.account.address })),
    });
    const deployment = RelayLedgerContract.deploy(wallet, await getRelayLedgerArtifact(), {
      immutablesHash: EthAddress.fromString(vault).toField(),
      salt: Fr.random(),
      universalDeploy: true,
    });
    const ledgerAddress = await deployment.getAddress();
    const deployedVault = await deploy(RelayVaultAbi, RelayVaultBytecode, [
      executor,
      timestamper,
      ledgerAddress.toString(),
    ]);
    if (!isAddressEqual(deployedVault, vault)) {
      throw new Error(`The RelayVault is at ${deployedVault}, not at the predicted ${vault}`);
    }
    const { contract: ledger } = await deployment.send({ from: accounts[0] });

    const harness = new RelayHarness(
      rollupSetup,
      l1,
      l1Wallet,
      relayerAccount,
      enclaveUrl,
      await mkdtemp(join(tmpdir(), 'app-e2e-relayer-')),
      ledger,
      executor,
      vault,
      withdrawer,
    );
    await harness.poll();
    return harness;
  }

  /** The L1 account that sends the relayer's transactions. */
  get relayerAddress(): Address {
    return this.relayerAccount.address;
  }

  /** Replaces the relayer with one that has no state. Like every relayer, it skips what was proven before it. */
  async restartRelayer(): Promise<void> {
    await this.relayer.stop();
    this.relayer = this.newRelayer();
    await this.poll();
  }

  /** One poll of the relayer: it finds the requests since its last poll and runs each one that pays. */
  poll(): Promise<void> {
    return this.relayer.runOnce();
  }

  async stop(): Promise<void> {
    await this.relayer.stop();
    await rm(this.stateDir, { recursive: true, force: true });
  }

  /** The request of `call` at the current L1 fees, with the wallet's price for it. */
  async plan(app: AztecAddress, call: L1Call, terms: RelayTerms) {
    const params = buildRelayParams(call, { ...terms, ...(await this.quote(terms.precondition !== undefined)) });
    return { params, ...identifyRelayRequest(app, params) };
  }

  /** The ledger call that makes the request `params`. Its sender is the request's app. */
  requestCall(params: RelayRequestParams): ContractFunctionInteraction {
    const { method, args } = toRequestRelayCall(params);
    return this.ledger.methods[method](...args);
  }

  /** Asks for `call` as `app`, in a tx of its own. The app's relay balance gets what the request can cost. */
  async request(app: AztecAddress, call: L1Call, terms: RelayTerms): Promise<RequestedRelay> {
    const { params, requestId, maxCost } = await this.plan(app, call, terms);
    await this.fund(app, maxCost);
    const { receipt } = await this.requestCall(params).send({ from: app });
    return { requestId, receipt };
  }

  /**
   * Sends `burn` on `portal` in a tx that also asks for its release, as the wallet does: `OxideWithdrawer.withdraw`
   * waits for the proof of the burn's message. The sender's relay balance gets what the request can cost.
   */
  async burnWithRelease(
    portal: Portal,
    burn: WithdrawOperation,
    { gasLimit, feeJar, also }: ReleaseTerms,
  ): Promise<RequestedRelay> {
    const deployment: ReleaseDeployment = {
      oxideWithdrawer: this.withdrawer,
      domain: portal.portalDomain,
      feeJar: feeJar.toString(),
    };
    // Every term but the finalization data is fixed here, so the simulated request and the signed one cost the same.
    const options = { gasLimit, ...(await this.quote(true)), salt: Fr.random().toString() };
    const params = (finalizationData: WithdrawalFinalizationData) =>
      buildRelayParams(withdrawalReleaseCall(deployment, finalizationData), {
        ...options,
        precondition: { message: withdrawalReleaseMessage(deployment.domain, finalizationData) },
      });
    await this.fund(burn.from, identifyRelayRequest(burn.from, params(buildSimulationFinalizationData(burn))).maxCost);
    const { receipt, withdrawals } = await portal
      .prebuiltOps({
        ...burn,
        buildFinalizationRequestCall: finalizationData => this.requestCall(params(finalizationData)),
      })
      .submit(burn.from, also);
    return {
      requestId: identifyRelayRequest(burn.from, params(withdrawals[0].finalizationData)).requestId,
      receipt,
    };
  }

  /** Deposits `amount` of the fee asset for `app` in the vault, and credits it on the ledger. */
  async fund(app: AztecAddress, amount: bigint): Promise<void> {
    const { l1, l1Wallet } = this;
    const { l1ContractAddresses } = this.rollupSetup.context.deployL1ContractsValues;
    const owner = l1Wallet.account.address;
    const feeAsset = l1ContractAddresses.feeJuiceAddress.toString();
    const handler = l1ContractAddresses.feeAssetHandlerAddress;
    if (!handler) {
      throw new Error('The chain has no FeeAssetHandler to mint the fee asset with');
    }
    const balance = () =>
      l1.readContract({ address: feeAsset, abi: erc20Abi, functionName: 'balanceOf', args: [owner] });
    while ((await balance()) < amount) {
      await mined(
        l1,
        await l1Wallet.writeContract({
          address: handler.toString(),
          abi: FeeAssetHandlerAbi,
          functionName: 'mint',
          args: [owner],
        }),
      );
    }
    await mined(
      l1,
      await l1Wallet.writeContract({
        address: feeAsset,
        abi: erc20Abi,
        functionName: 'approve',
        args: [this.vault, amount],
      }),
    );
    const receipt = await mined(
      l1,
      await l1Wallet.writeContract({
        address: this.vault,
        abi: RelayVaultAbi,
        functionName: 'deposit',
        args: [app.toString(), amount],
      }),
    );
    const [credited] = parseEventLogs({ abi: RelayVaultAbi, eventName: 'Credited', logs: receipt.logs });
    if (!credited) {
      throw new Error(`The RelayVault deposit ${receipt.transactionHash} credited nothing`);
    }
    await this.rollupSetup.makeInboxMessageConsumable(Fr.fromHexString(credited.args.messageHash));
    await this.ledger.methods.credit(app, credited.args.amount, credited.args.messageIndex).send({ from: app });
  }

  /** The relayer that the RelayExecutor's receipt for `requestId` names, or undefined while there is no receipt. */
  private async relayerOf(requestId: Hex): Promise<Address | undefined> {
    const [relayer] = await this.l1.readContract({
      address: this.executor,
      abi: RelayExecutorAbi,
      functionName: 'receipts',
      args: [requestId],
    });
    return isAddressEqual(relayer, zeroAddress) ? undefined : relayer;
  }

  /** Whether the RelayExecutor holds a receipt for `requestId`: a relayer ran its call, and the call did not revert. */
  async executed(requestId: Hex): Promise<boolean> {
    return (await this.relayerOf(requestId)) !== undefined;
  }

  /** Polls the relayer until it has run `requestId`, and returns the L1 transaction that ran it. */
  async waitForExecution(requestId: Hex): Promise<RelayExecution> {
    const relayer = await retryUntil(
      async () => {
        await this.poll();
        return this.relayerOf(requestId);
      },
      `the relay of request ${requestId}`,
      EXECUTION_TIMEOUT_S,
      0.2,
    );
    const [event] = await this.l1.getContractEvents({
      address: this.executor,
      abi: RelayExecutorAbi,
      eventName: 'CallExecuted',
      args: { requestId },
      fromBlock: 0n,
      strict: true,
    });
    if (!event) {
      throw new Error(`The RelayExecutor holds a receipt for ${requestId} and no CallExecuted event`);
    }
    return { relayer, txHash: event.transactionHash, callGas: event.args.callGas };
  }

  /** A relayer with no state. Its first poll sets where it reads requests from: after the proven tip. */
  private newRelayer(): Relayer {
    const { aztecNode } = this.rollupSetup.context;
    const { l1, enclaveUrl, withdrawer } = this;
    return new Relayer({
      node: aztecNode,
      l1,
      // The L1 mines each tx as it arrives, so a short poll only bounds a wait that should not happen.
      submitter: new PublicSubmitter(l1, this.relayerAccount, 20),
      ledger: this.ledger.address,
      vault: this.vault,
      statePath: join(this.stateDir, `${randomBytes(4).toString('hex')}.json`),
      oxide: enclaveUrl ? createOxide({ enclaveUrl, withdrawer, node: aztecNode, l1 }) : undefined,
    });
  }

  /** The wallet's price and deadline of a request at the current L1 fees. One with a precondition waits for a proof. */
  private async quote(waitsForProof: boolean) {
    const { l1 } = this;
    const quote = await readRelayQuote(this.rollupSetup.context.aztecNode, {
      l1,
      claimBaseFee: () => claimBaseFee(l1),
    });
    return {
      price: priceRelay(quote.inputs, { waitsForProof, withLatencyTip: false }),
      deadline: relayDeadline(quote.chainNow),
    };
  }
}

/** The receipt of an L1 tx of the harness's own account. Throws when the tx reverted. */
async function mined(l1: PublicClient, hash: Hex): Promise<TransactionReceipt> {
  const receipt = await l1.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') {
    throw new Error(`L1 tx ${hash} reverted`);
  }
  return receipt;
}
