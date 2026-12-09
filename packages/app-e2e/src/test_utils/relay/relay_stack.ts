// aztec-relay next to a suite's rollup: its L1 contracts, its ledger, zk.money's RelaySponsor as the ledger's app, and
// the relayer of `vendor/aztec-relay` in this process. It follows aztec-relay's own e2e setup (`relay_setup.ts`).
import { FeeAssetHandlerAbi, RollupAbi } from '@aztec-foundation/l1-artifacts';
import { AztecAddress, EthAddress } from '@aztec-labs/aztec.js/addresses';
import { Contract } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { createAndSyncProverNode, getPrivateKeyFromIndex } from '@aztec-labs/end-to-end/fixtures/utils.js';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { retryUntil } from '@aztec-labs/foundation/retry';
import { loadContractArtifact } from '@aztec-labs/stdlib/abi';
import type { NoirCompiledContract } from '@aztec-labs/stdlib/noir';
import { ExecutionPayload, type TxHash } from '@aztec-labs/stdlib/tx';

import {
  ProofTimestamperAbi,
  ProofTimestamperBytecode,
  RelayExecutorAbi,
  RelayExecutorBytecode,
  RelayVaultAbi,
  RelayVaultBytecode,
} from '@aztec-relay/l1-contracts';
import { RelayLedgerContractArtifact } from '@aztec-relay/noir-contracts.js/RelayLedger';
import { type ProverConfig, PublicSubmitter, Relayer } from '@aztec-relay/relayer';
import { RelayWithdrawalAdapterAbi, RelayWithdrawalAdapterBytecode } from '@obsidion/l1-contracts/artifacts.js';

import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  createPublicClient,
  erc20Abi,
  getContractAddress,
  http,
  isAddressEqual,
  maxUint256,
  parseEventLogs,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { expect } from 'vitest';

import type { SponsoredRelay } from '../../../../sdk/src/services/relay/sponsoredRelay.js';
import { deploy, waitForL1 } from '../l1/l1.js';
import type { RollupSetup } from '../rollup/rollup_setup.js';

/** The delay of the sponsor's gas limits and tip caps (`CHANGE_DELAY` in `relay_sponsor/src/config.nr`). */
export const SPONSOR_CHANGE_DELAY_SECONDS = 3600n;
/** `CLAIM_WINDOW` of the suite's vault, as in aztec-relay's e2e. */
const CLAIM_WINDOW = 3600n;
/** The anvil account that the prover node publishes from. Upstream's setup leaves it free without a prover node. */
const PROVER_PUBLISHER_ACCOUNT_INDEX = 2;

/** The compiled RelaySponsor of `pnpm build-contracts`. `@obsidion/contracts` does not export its artifact. */
const SPONSOR_ARTIFACT_URL = new URL(
  '../../../../contracts/src/artifacts/target/relay_sponsor/relay_sponsor-RelaySponsor.json',
  import.meta.url,
);

/** An L1 function the sponsor pays for, and the most gas that a request for it can ask for. */
export interface SponsoredFunction {
  target: Address;
  selector: number;
  maxGasLimit: bigint;
}

export interface RelayStackOptions {
  /** The L2 account that deploys the ledger and the sponsor, and is the sponsor's admin. */
  admin: AztecAddress;
  /** The L1 key the relayer sends from, and the prover id of its prover node. */
  relayerPrivateKey: Hex;
  /** The AZTEC of a full allowance of one subscriber. */
  allowance: bigint;
  tipCaps: { maxRelayTip: bigint; maxLatencyTip: bigint };
}

export class RelayStack {
  private relayer?: Relayer;
  private proverNode?: Awaited<ReturnType<typeof createAndSyncProverNode>>['proverNode'];
  private readonly stateDir = mkdtempSync(join(tmpdir(), 'app-e2e-aztec-relay-'));

  private constructor(
    private readonly rollupSetup: RollupSetup,
    private readonly admin: AztecAddress,
    private readonly relayerPrivateKey: Hex,
    /** Reads only. The relayer and the SDK's quotes read L1 through it. */
    readonly publicClient: PublicClient<Transport, Chain>,
    readonly vault: Address,
    readonly executor: Address,
    readonly timestamper: Address,
    /** zk.money's `RelayWithdrawalAdapter`, the target of a relayed withdrawal. */
    readonly withdrawalAdapter: Address,
    /** The fee asset that the vault holds and pays relayers in. */
    readonly aztec: Address,
    readonly ledger: Contract,
    readonly sponsor: Contract,
  ) {}

  /** Deploys the relay contracts, the ledger, the sponsor and the withdrawal adapter. Nothing is funded or sponsored. */
  static async deploy(rollupSetup: RollupSetup, opts: RelayStackOptions): Promise<RelayStack> {
    const { wallet, config, deployL1ContractsValues } = rollupSetup.context;
    const { l1Client, l1ContractAddresses } = deployL1ContractsValues;
    const publicClient = createPublicClient({ chain: l1Client.chain, transport: http(config.l1RpcUrls[0]) });
    const rollup = l1ContractAddresses.rollupAddress.toString();

    const executor = await deploy(l1Client, RelayExecutorAbi, RelayExecutorBytecode, [rollup]);
    const timestamper = await deploy(l1Client, ProofTimestamperAbi, ProofTimestamperBytecode, [rollup]);
    const withdrawalAdapter = await deploy(l1Client, RelayWithdrawalAdapterAbi, RelayWithdrawalAdapterBytecode);

    // The ledger's address commits to the vault, and the vault names the ledger, so the vault's address is predicted.
    const vault = getContractAddress({
      from: l1Client.account.address,
      nonce: BigInt(await l1Client.getTransactionCount({ address: l1Client.account.address })),
    });
    // The ledger is deployed with this package's aztec.js, not through the bindings' `deploy`: pnpm gives
    // @aztec-relay/noir-contracts.js another instance of aztec.js, and the node cannot run the public functions of a
    // contract that instance deployed (`AVM simulation failed: std::bad_cast`).
    const ledgerDeployment = Contract.deploy(wallet, RelayLedgerContractArtifact, [], undefined, {
      immutablesHash: EthAddress.fromString(vault).toField(),
      deployer: opts.admin,
    });
    const ledgerAddress = await ledgerDeployment.getAddress();
    const deployedVault = await deploy(l1Client, RelayVaultAbi, RelayVaultBytecode, [
      executor,
      timestamper,
      ledgerAddress.toString(),
      CLAIM_WINDOW,
    ]);
    expect(isAddressEqual(deployedVault, vault)).toBe(true);
    const { contract: ledger } = await ledgerDeployment.send({ from: opts.admin });
    expect(ledger.address).toEqual(ledgerAddress);

    const sponsorArtifact = loadContractArtifact(
      JSON.parse(readFileSync(SPONSOR_ARTIFACT_URL, 'utf8')) as NoirCompiledContract,
    );
    const { contract: sponsor } = await Contract.deploy(wallet, sponsorArtifact, [
      // The keys are the fields of the sponsor's `Config` and `TipCaps`.
      /* eslint-disable camelcase */
      { ledger: ledger.address, admin: opts.admin, allowance: opts.allowance, refill_period: 0n },
      { max_relay_tip: opts.tipCaps.maxRelayTip, max_latency_tip: opts.tipCaps.maxLatencyTip },
      /* eslint-enable camelcase */
    ]).send({ from: opts.admin });

    return new RelayStack(
      rollupSetup,
      opts.admin,
      opts.relayerPrivateKey,
      publicClient,
      vault,
      executor,
      timestamper,
      withdrawalAdapter,
      l1ContractAddresses.feeJuiceAddress.toString(),
      ledger,
      sponsor,
    );
  }

  private get l1Client(): ExtendedViemWalletClient {
    return this.rollupSetup.context.deployL1ContractsValues.l1Client;
  }

  private get rollup(): Address {
    return this.rollupSetup.context.deployL1ContractsValues.l1ContractAddresses.rollupAddress.toString();
  }

  get relayerAddress(): Address {
    return privateKeyToAccount(this.relayerPrivateKey).address;
  }

  /** The sponsor as the SDK's relay builders take it, for requests that `user` pays for. */
  relayFor(user: AztecAddress): SponsoredRelay {
    return {
      sponsor: this.sponsor as unknown as SponsoredRelay['sponsor'],
      user,
      l1Client: this.publicClient as PublicClient,
      rollup: this.rollup,
    };
  }

  /**
   * Deposits `amount` of AZTEC into the vault for the sponsor and credits it on the ledger: the vault's L1-to-L2
   * message, then `RelayLedger.credit`.
   */
  async fundSponsor(amount: bigint): Promise<void> {
    const { l1Client } = this;
    const handler = this.rollupSetup.context.deployL1ContractsValues.l1ContractAddresses.feeAssetHandlerAddress!;
    const mintAmount = await l1Client.readContract({
      address: handler.toString(),
      abi: FeeAssetHandlerAbi,
      functionName: 'mintAmount',
    });
    for (let minted = 0n; minted < amount; minted += mintAmount) {
      await waitForL1(
        l1Client,
        await l1Client.writeContract({
          address: handler.toString(),
          abi: FeeAssetHandlerAbi,
          functionName: 'mint',
          args: [l1Client.account.address],
        }),
      );
    }
    await waitForL1(
      l1Client,
      await l1Client.writeContract({
        address: this.aztec,
        abi: erc20Abi,
        functionName: 'approve',
        args: [this.vault, maxUint256],
      }),
    );
    const receipt = await l1Client.waitForTransactionReceipt({
      hash: await l1Client.writeContract({
        address: this.vault,
        abi: RelayVaultAbi,
        functionName: 'deposit',
        args: [this.sponsor.address.toString(), amount],
      }),
    });
    expect(receipt.status).toBe('success');
    const [{ args }] = parseEventLogs({ abi: RelayVaultAbi, eventName: 'Credited', logs: receipt.logs });
    await this.rollupSetup.makeInboxMessageConsumable(Fr.fromHexString(args.messageHash));
    const before = await this.ledgerBalance();
    await this.ledger.methods
      .credit(AztecAddress.fromStringUnsafe(args.app), args.amount, args.messageIndex)
      .send({ from: this.admin });
    expect(await this.ledgerBalance()).toBe(before + amount);
  }

  /** As the admin, makes the sponsor pay for each function. The limits take effect `SPONSOR_CHANGE_DELAY_SECONDS` later. */
  async sponsorFunctions(functions: SponsoredFunction[]): Promise<void> {
    for (const { target, selector, maxGasLimit } of functions) {
      await this.sponsor.methods
        .increase_max_gas_limit(EthAddress.fromString(target), selector, maxGasLimit)
        .send({ from: this.admin });
    }
  }

  /** The sponsor's balance on the ledger: the AZTEC that its requests can still cost. */
  async ledgerBalance(): Promise<bigint> {
    const { result } = await this.ledger.methods.balance_of(this.sponsor.address).simulate({ from: this.admin });
    return BigInt(result as bigint);
  }

  aztecBalance(owner: Address): Promise<bigint> {
    return this.l1Client.readContract({ address: this.aztec, abi: erc20Abi, functionName: 'balanceOf', args: [owner] });
  }

  ethPerFeeAsset(blockNumber?: bigint): Promise<bigint> {
    return this.l1Client.readContract({
      address: this.rollup,
      abi: RollupAbi,
      functionName: 'getEthPerFeeAsset',
      blockNumber,
    });
  }

  /** The executor's `CallExecuted` of the request, once its call ran. */
  async callExecuted(requestId: Hex) {
    const [executed] = await this.l1Client.getContractEvents({
      address: this.executor,
      abi: RelayExecutorAbi,
      eventName: 'CallExecuted',
      args: { requestId },
      fromBlock: 0n,
    });
    return executed;
  }

  /** The vault's `Claimed` of the request, once the relayer was paid for it. */
  async claimed(requestId: Hex) {
    const [claimed] = await this.l1Client.getContractEvents({
      address: this.vault,
      abi: RelayVaultAbi,
      eventName: 'Claimed',
      args: { requestId, relayer: this.relayerAddress },
      fromBlock: 0n,
    });
    return claimed;
  }

  /** The vault's `LatencyTipClaimed` of the request, once the relayer was paid the tip as the first prover. */
  async latencyTipClaimed(requestId: Hex) {
    const [claimed] = await this.l1Client.getContractEvents({
      address: this.vault,
      abi: RelayVaultAbi,
      eventName: 'LatencyTipClaimed',
      args: { requestId, prover: this.relayerAddress },
      fromBlock: 0n,
    });
    return claimed;
  }

  /** Starts aztec-relay's relayer in this process. With `prover`, it also proves for latency tips. */
  startRelayer({ prover }: { prover?: ProverConfig } = {}): Relayer {
    // An automine L1 mines each tx at once, so a short receipt poll keeps the relayer from waiting on viem's default.
    const pollIntervalMs = this.rollupSetup.context.aztecNodeService.getAutomineSequencer() ? 250 : undefined;
    this.relayer = new Relayer({
      node: this.rollupSetup.context.aztecNode,
      l1: this.publicClient,
      submitter: new PublicSubmitter(this.publicClient, privateKeyToAccount(this.relayerPrivateKey), pollIntervalMs),
      ledger: this.ledger.address,
      vault: this.vault,
      statePath: join(this.stateDir, `${randomUUID()}.json`),
      prover,
      pollIntervalMs: 500,
    });
    this.relayer.start();
    return this.relayer;
  }

  /**
   * Starts a prover node that proves under the relayer's address and submits through the `ProofTimestamper`, and
   * only when the relayer asks: it proves no full epoch on its own. Every block before the call is marked as proven,
   * so the node proves only what comes after.
   */
  async startProverNode(): Promise<ProverConfig['node']> {
    const { cheatCodes, config, dateProvider, telemetryClient, genesis, aztecNodeService, directoryToCleanup } =
      this.rollupSetup.context;
    await cheatCodes.rollup.advanceToNextEpoch();
    await cheatCodes.rollup.markAsProven();
    await this.settleAfterTimeJump();
    const overrides = {
      dataDirectory: join(directoryToCleanup, 'relay-prover-node'),
      proverId: EthAddress.fromString(this.relayerAddress),
      proofSubmissionTargetAddress: EthAddress.fromString(this.timestamper),
      proverNodeDisableFullEpochProving: true,
    };
    ({ proverNode: this.proverNode } = await createAndSyncProverNode(
      `0x${getPrivateKeyFromIndex(PROVER_PUBLISHER_ACCOUNT_INDEX)!.toString('hex')}`,
      config,
      overrides,
      { dateProvider, p2pClientDeps: { rpcTxProviders: [aztecNodeService] }, telemetry: telemetryClient },
      { genesis },
    ));
    return this.proverNode.getProverNode()!;
  }

  /**
   * Moves the chain's time past the sponsor's change delay, so the gas limits and tip caps set so far are in effect.
   * Every block before the jump is marked as proven, so the jump prunes nothing.
   */
  async passSponsorChangeDelay(): Promise<void> {
    const { cheatCodes, aztecNodeService } = this.rollupSetup.context;
    const automine = aztecNodeService.getAutomineSequencer();
    const target = (await this.l1Client.getBlock()).timestamp + SPONSOR_CHANGE_DELAY_SECONDS + 1n;
    if (automine) {
      await automine.prove();
      await automine.warpTo(Number(target));
    } else {
      await cheatCodes.rollup.markAsProven();
      await cheatCodes.eth.warp(target, { resetBlockInterval: true });
      await cheatCodes.rollup.markAsProven();
    }
    await this.settleAfterTimeJump();
  }

  /** A tx mined after a jump in time. Right after one the node can reject or drop a tx. */
  private async settleAfterTimeJump(): Promise<TxHash> {
    const { wallet } = this.rollupSetup.context;
    return await retryUntil(
      () =>
        wallet.sendTx(ExecutionPayload.empty(), { from: this.admin }).then(
          ({ receipt }) => receipt.txHash,
          () => undefined,
        ),
      'a tx mined after the jump in time',
      180,
      5,
    );
  }

  async stop(): Promise<void> {
    await this.relayer?.stop();
    await this.proverNode?.stop();
    rmSync(this.stateDir, { recursive: true, force: true });
  }
}
