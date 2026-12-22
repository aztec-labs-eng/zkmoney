import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { OxidePortalAbi, TestERC20Abi } from '@oxide/l1-contracts';
import { computeRecipientCommitment } from '@oxide/oxide-lib/recipient_commitment.js';

import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import { defaultForwardingTableFees } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import {
  readSIPAImplementations,
  type SIPAImplementations,
} from '@obsidion/l1-contracts/deploy/deploy_sipa_factory.js';
import { readForwardingTableRow } from '@obsidion/l1-contracts/forwarding_table.js';
import { encodeDepositIntentData } from '@obsidion/l1-contracts/intent.js';
import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { predictSIPA } from '@obsidion/l1-contracts/sipa_factory.js';
import { deriveRecoveryCommitment } from '@obsidion/l1-contracts/sipa_recovery_commitment.js';
import { buildSipaDeployAndSweepOperation } from '@obsidion/l1-contracts/sipa_sweep_operation.js';
import { type Address, type Hex, type PublicClient, bytesToHex, getAddress, getContract, keccak256 } from 'viem';

import { addTestForwardingTableRows } from '../deposit/forwarding_table.js';
import type { Portal } from '../portal/portal.js';
import { PortalFactory } from '../portal/portal_factory.js';
import type { RollupSetup } from '../rollup/rollup_setup.js';

export interface DestinationDeployment {
  depositSIPAFactory: Address;
  broadcaster: BroadcasterContract;
  version: Portal;
  portals: readonly DestinationPortal[];
}

export interface DestinationPortal {
  underlying: Address;
  portal: Portal;
  depositSubsidy: Address;
  forwardingTable: Address;
  implementations: SIPAImplementations;
}

export interface DestinationCommitment {
  destination: DestinationPortal;
  recipient: AztecAddress;
  sharedSecretSalt: Fr;
  recipientCommitment: Hex;
}

export interface DestinationDeposit extends DestinationCommitment {
  sipa: Address;
  sweep: BroadcastL1Operation;
}

export class Destinations {
  private constructor(
    private readonly publicClient: PublicClient,
    readonly deployment: DestinationDeployment,
  ) {}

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
      depositSubsidy: portal.depositSubsidyAddress.toString() as Address,
      forwardingTable,
      implementations,
    }));
    const { contract: broadcaster } = await BroadcasterContract.deploy(
      dest.context.wallet,
      await getBroadcasterArtifact(),
    ).send({
      from: dest.context.accounts[0],
    });
    return new Destinations(publicClient, {
      depositSIPAFactory: factories.depositSIPAFactory,
      broadcaster,
      version,
      portals,
    });
  }

  forUnderlying(underlying: Address): DestinationPortal {
    const destination = this.deployment.portals.find(d => d.underlying === getAddress(underlying));
    if (!destination) {
      throw new Error(`The destination has no portal for the underlying ${underlying}`);
    }
    return destination;
  }

  async prepareDeposit(
    destination: DestinationPortal,
    recipient: AztecAddress,
    { operationExecutor }: { operationExecutor: Address },
  ): Promise<DestinationDeposit> {
    const { sharedSecretSalt, recipientCommitment } = await this.prepareCommitment(destination, recipient);
    const intentData = encodeDepositIntentData(recipientCommitment);
    const intentHash = keccak256(intentData);
    const recoveryCommitment = deriveRecoveryCommitment(sharedSecretSalt, EthAddress.random()).toString() as Hex;
    const { deployArgs, sipa } = await this.predictSipa(
      destination.implementations.depositSIPAImplementation,
      intentHash,
      recoveryCommitment,
    );
    const sweep = buildSipaDeployAndSweepOperation({
      sipa,
      sipaFactory: this.deployment.depositSIPAFactory,
      deployArgs,
      sweepArgs: { token: destination.underlying, relayer: operationExecutor, intentData, proofs: '0x' },
      depositSubsidy: destination.depositSubsidy,
      payoutToken: destination.underlying,
      condition: L1OperationCondition.balance(
        EthAddress.fromString(destination.underlying),
        EthAddress.fromString(sipa),
      ),
    });
    return { destination, recipient, sharedSecretSalt, recipientCommitment, sipa, sweep };
  }

  async prepareCommitment(destination: DestinationPortal, recipient: AztecAddress): Promise<DestinationCommitment> {
    const sharedSecretSalt = Fr.random();
    const recipientCommitment = bytesToHex((await computeRecipientCommitment(sharedSecretSalt, recipient)).toBuffer());
    return { destination, recipient, sharedSecretSalt, recipientCommitment };
  }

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

  private async predictSipa(implementation: Address, intentHash: Hex, recoveryCommitment: Hex) {
    const deployArgs = { implementation, intentHash, recoveryCommitment, resweepable: false };
    const sipa = await predictSIPA(this.publicClient, this.deployment.depositSIPAFactory, deployArgs);
    return { deployArgs, sipa };
  }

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

  async receivedBy(underlying: Address, to: Address): Promise<bigint> {
    const transfers = await getContract({
      address: underlying,
      abi: TestERC20Abi,
      client: this.publicClient,
    }).getEvents.Transfer({ to }, { fromBlock: 0n });
    return transfers.reduce((sum, t) => sum + (t.args.value ?? 0n), 0n);
  }
}
