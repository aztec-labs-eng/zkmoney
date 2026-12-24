// The destination deployment: one portal for each L1 underlying, all in one portal-factory version, and the deposit
// route into each portal. The migration flow reads only the `DestinationDeployment` data, so it does not depend on the
// token or on how the portals were deployed.
import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { OxidePortalAbi, TestERC20Abi } from '@oxide/l1-contracts';
import { computeRecipientCommitment } from '@oxide/oxide-lib/recipient_commitment.js';

import { defaultForwardingTableFees } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import {
  readSIPAImplementations,
  type SIPAImplementations,
} from '@obsidion/l1-contracts/deploy/deploy_sipa_factory.js';
import { readForwardingTableRow } from '@obsidion/l1-contracts/forwarding_table.js';
import { encodeDepositIntentData } from '@obsidion/l1-contracts/intent.js';
import type { L1Call } from '@obsidion/l1-contracts/l1_call.js';
import { depositSweepGasLimit } from '@obsidion/l1-contracts/relay_gas.js';
import { predictSIPA } from '@obsidion/l1-contracts/sipa_factory.js';
import { deriveRecoveryCommitment } from '@obsidion/l1-contracts/sipa_recovery_commitment.js';
import { buildSipaSweepCall } from '@obsidion/l1-contracts/sipa_sweep_call.js';
import { type Address, type Hex, type PublicClient, bytesToHex, getAddress, getContract, keccak256 } from 'viem';

import { addTestForwardingTableRows } from '../deposit/forwarding_table.js';
import { FEE_JAR } from '../l1/l1.js';
import type { Portal } from '../portal/portal.js';
import { PortalFactory } from '../portal/portal_factory.js';
import type { RollupSetup } from '../rollup/rollup_setup.js';

/**
 * What every destination portal shares: one portal-factory version with its TeeRegistry and TEE key, and the deposit
 * SIPA factory.
 */
export interface DestinationDeployment {
  depositSIPAFactory: Address;
  /** The portal that started the version. Each later portal deploys into its version and links its TEE key. */
  version: Portal;
  portals: readonly DestinationPortal[];
}

/** The destination portal for one L1 underlying, and the contracts that a deposit into it goes through. */
export interface DestinationPortal {
  underlying: Address;
  portal: Portal;
  /** The table that the destination SIPA factories pin. It routes each underlying to its portal. */
  forwardingTable: Address;
  /** The implementations of the destination SIPA factories. */
  implementations: SIPAImplementations;
}

/**
 * The recipient commitment of one deposit into a destination portal, and the secret with which its user claims it on
 * L2. A direct migration deposits under it. A deposit SIPA sweeps under it.
 */
export interface DestinationCommitment {
  destination: DestinationPortal;
  recipient: AztecAddress;
  sharedSecretSalt: Fr;
  recipientCommitment: Hex;
}

/**
 * A deposit SIPA that the destination wallet derives for one user. A recovery pays into it, and a relayed sweep moves
 * its funds into the destination portal for the user's recipient commitment.
 */
export interface DestinationDeposit extends DestinationCommitment {
  sipa: Address;
  /** The factory call that deploys the SIPA and sweeps it, and the gas limit of its relay. */
  sweep: { call: L1Call; gasLimit: bigint };
}

export class Destinations {
  private constructor(
    private readonly publicClient: PublicClient,
    private readonly chainId: bigint,
    readonly deployment: DestinationDeployment,
  ) {}

  /**
   * Deploys one destination portal for each underlying, all in one portal-factory version bound to `registry`, and
   * lists each underlying at its portal in the forwarding table of the destination SIPA factories.
   */
  static async deploy(
    dest: RollupSetup,
    publicClient: PublicClient,
    { underlyings, registry }: { underlyings: Address[]; registry: Address },
  ): Promise<Destinations> {
    const { l1Client } = dest.context.deployL1ContractsValues;
    const factory = new PortalFactory(dest);
    const factories = dest.sipaFactories;
    let version: Portal | undefined;
    const deployed: { underlying: Address; portal: Portal }[] = [];
    for (const underlying of new Set(underlyings.map(u => getAddress(u)))) {
      const token = getContract({
        address: underlying,
        abi: TestERC20Abi,
        client: l1Client as ExtendedViemWalletClient,
      });
      const portal = await factory.deployPortal(
        version ? { token, version } : { token, registry: EthAddress.fromString(registry) },
      );
      version ??= portal;
      deployed.push({ underlying, portal });
    }
    if (!version) {
      throw new Error('The destination needs at least one underlying');
    }
    // Each SIPA type has one factory, and the factories pin one table, so every portal shares one table and one
    // implementation set.
    const forwardingTable = dest.forwardingTable.toString() as Address;
    await addTestForwardingTableRows(l1Client, publicClient, forwardingTable, {
      rows: deployed.map(({ underlying, portal }) => ({
        token: underlying,
        portal: portal.portal.address.toString() as Address,
      })),
      fees: defaultForwardingTableFees(factories),
    });
    const implementations = await readSIPAImplementations(publicClient, factories);
    const portals: DestinationPortal[] = deployed.map(({ underlying, portal }) => ({
      underlying,
      portal,
      forwardingTable,
      implementations,
    }));
    return new Destinations(publicClient, BigInt(l1Client.chain.id), {
      depositSIPAFactory: factories.depositSIPAFactory,
      version,
      portals,
    });
  }

  /** The destination for an underlying. Migration never converts one asset into another. */
  forUnderlying(underlying: Address): DestinationPortal {
    const destination = this.deployment.portals.find(d => d.underlying === getAddress(underlying));
    if (!destination) {
      throw new Error(`The destination has no portal for the underlying ${underlying}`);
    }
    return destination;
  }

  /**
   * Derives a fresh deposit SIPA for `recipient`, and the sweep that the wallet asks a relayer for once the SIPA holds
   * the underlying: the factory deploys the SIPA and sweeps it in one call.
   */
  async prepareDeposit(destination: DestinationPortal, recipient: AztecAddress): Promise<DestinationDeposit> {
    const { sharedSecretSalt, recipientCommitment } = await this.prepareCommitment(destination, recipient);
    const intentData = encodeDepositIntentData(recipientCommitment);
    const intentHash = keccak256(intentData);
    const recoveryCommitment = deriveRecoveryCommitment(sharedSecretSalt, EthAddress.random()).toString() as Hex;
    const { deployArgs, sipa } = await this.predictSipa(
      destination.implementations.depositSIPAImplementation,
      intentHash,
      recoveryCommitment,
    );
    const shape = { deployed: false, deployAndSweep: true };
    const call = buildSipaSweepCall({
      ...shape,
      sipa,
      sipaFactory: this.deployment.depositSIPAFactory,
      deployArgs,
      // The sweep names the fee jar for the sweep tip of its row. The rows carry no tip.
      sweepArgs: { token: destination.underlying, relayer: FEE_JAR.toString(), intentData, proofs: '0x' },
    });
    const gasLimit = depositSweepGasLimit({ ...shape, chainId: this.chainId, token: destination.underlying });
    return { destination, recipient, sharedSecretSalt, recipientCommitment, sipa, sweep: { call, gasLimit } };
  }

  /** Derives a fresh recipient commitment for `recipient` on `destination`, as the destination wallet does. */
  async prepareCommitment(destination: DestinationPortal, recipient: AztecAddress): Promise<DestinationCommitment> {
    const sharedSecretSalt = Fr.random();
    const recipientCommitment = bytesToHex((await computeRecipientCommitment(sharedSecretSalt, recipient)).toBuffer());
    return { destination, recipient, sharedSecretSalt, recipientCommitment };
  }

  /** The amount that a SIPA of `sipaFactory` keeps from a sweep on `destination`: the tip and the beneficiary fee. */
  async sweepFee(sipaFactory: Address, destination: DestinationPortal): Promise<bigint> {
    const row = await readForwardingTableRow(
      this.publicClient,
      destination.forwardingTable,
      destination.underlying,
      sipaFactory,
    );
    if (!row) {
      throw new Error(`The destination has no sweep fee for the SIPAs of factory ${sipaFactory}`);
    }
    return row.sweepTip + row.beneficiaryFee;
  }

  /** The deploy arguments of a SIPA, and the address at which the destination SIPA factory deploys it. */
  private async predictSipa(implementation: Address, intentHash: Hex, recoveryCommitment: Hex) {
    const deployArgs = { implementation, intentHash, recoveryCommitment, resweepable: false };
    const sipa = await predictSIPA(this.publicClient, this.deployment.depositSIPAFactory, deployArgs);
    return { deployArgs, sipa };
  }

  /**
   * The deposit that the destination portal made for `deposit`'s recipient commitment. It throws unless there is one.
   */
  async findDeposit(
    deposit: Pick<DestinationCommitment, 'destination' | 'recipientCommitment'>,
  ): Promise<{ amount: bigint; key: Fr; index: bigint }> {
    const events = await getContract({
      address: deposit.destination.portal.portal.address.toString() as Address,
      abi: OxidePortalAbi,
      client: this.publicClient,
    }).getEvents.Deposit({ recipientCommitment: deposit.recipientCommitment }, { fromBlock: 0n });
    if (events.length !== 1) {
      throw new Error(
        `Expected one destination deposit for recipient commitment ${deposit.recipientCommitment}, found ` +
          `${events.length}`,
      );
    }
    const { amount, key, index } = events[0].args;
    return { amount: amount!, key: Fr.fromHexString(key!), index: index! };
  }

  /** The underlying that each transfer into `to` carried, summed. */
  async receivedBy(underlying: Address, to: Address): Promise<bigint> {
    const transfers = await getContract({
      address: underlying,
      abi: TestERC20Abi,
      client: this.publicClient,
    }).getEvents.Transfer({ to }, { fromBlock: 0n });
    return transfers.reduce((sum, t) => sum + (t.args.value ?? 0n), 0n);
  }
}
