// A withdrawal's release: the burn's tx asks aztec-relay for `OxideWithdrawer.withdraw`, and the relayer runs it with
// the Outbox witness and the enclave's signature once the burn's message is proven.
import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { plainPayoutRelease, withdrawalGasLimit } from '@obsidion/l1-contracts/relay_gas.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { FEE_JAR } from './test_utils/l1/l1.js';
import type { Portal } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { RelayHarness } from './test_utils/relay/relay_harness.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';
import { type RoutedEnclave, startRoutedEnclave } from './test_utils/tee/routed_enclave.js';

const TIMEOUT = 600_000;

const AMOUNT = 1_000n * 10n ** 18n;
const PROVER_TIP = 70n * 10n ** 18n;
const WITHDRAWAL_FEE = 10n ** 17n;
/** What a recipient gets of a withdrawal of `AMOUNT`. */
const PAYOUT = AMOUNT - PROVER_TIP - WITHDRAWAL_FEE;

const BOB = EthAddress.fromString(`0x${'b0b'.padStart(40, '0')}`);
const CAROL = EthAddress.fromString(`0x${'ca201'.padStart(40, '0')}`);
const DAVE = EthAddress.fromString(`0x${'da7e'.padStart(40, '0')}`);

describe('e2e_withdrawal_release', () => {
  let rollupSetup: LightRollupSetup;
  let enclave: RoutedEnclave;
  let relay: RelayHarness;
  let portal: Portal;
  /** A portal of another token in `portal`'s version: it shares the TeeRegistry and the enclave's keys. */
  let secondPortal: Portal;
  let alice: AztecAddress;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start();
    [alice] = rollupSetup.context.accounts;
    // The relayer gets each release's finalization signature from the enclave whose keys the portal registers.
    enclave = await startRoutedEnclave();
    const factory = new PortalFactory(rollupSetup);
    const withdrawalFee = { fee: WITHDRAWAL_FEE, beneficiary: FEE_JAR };
    portal = await factory.deployPortal({ mintAmount: 2n * AMOUNT, signer: enclave.signer, withdrawalFee });
    secondPortal = await factory.deployPortal({ mintAmount: AMOUNT, version: portal, withdrawalFee });
    relay = await RelayHarness.start(rollupSetup, { enclaveUrl: enclave.url });
  }, TIMEOUT);

  afterAll(async () => {
    await relay?.stop();
    enclave?.stop();
    await rollupSetup?.teardown();
  });

  /** Alice deposits `AMOUNT` into `from` and burns it for `recipient` in a tx that asks for the release. */
  async function depositAndBurn(from: Portal, recipient: EthAddress) {
    const chainId = BigInt(rollupSetup.context.deployL1ContractsValues.l1Client.chain.id);
    await from.depositAndStore(alice, AMOUNT);
    return relay.burnWithRelease(from, from.payoutBurn(alice, recipient, AMOUNT, 0n, PROVER_TIP), {
      gasLimit: withdrawalGasLimit(plainPayoutRelease({ chainId, token: from.token.address })),
      feeJar: FEE_JAR,
    });
  }

  it(
    'pays the recipient and the fee jar, and leaves the prover tip in the portal',
    async () => {
      const before = { portal: await portal.getPortalBalance(), feeJar: await portal.getPublicTokenBalance(FEE_JAR) };
      const { receipt, requestId } = await depositAndBurn(portal, BOB);
      await rollupSetup.waitForReceiptProven(receipt);
      const { relayer } = await relay.waitForExecution(requestId);

      expect(relayer).toBe(relay.relayerAddress);
      expect(await portal.getPublicTokenBalance(BOB)).toBe(PAYOUT);
      expect(await portal.getPublicTokenBalance(FEE_JAR)).toBe(before.feeJar + WITHDRAWAL_FEE);
      // The prover tip waits in the portal for the prover's claim.
      expect(await portal.getPortalBalance()).toBe(before.portal + PROVER_TIP);
      // No call pays the relayer, and the contracts that the release runs through keep nothing.
      for (const address of [relay.relayerAddress, relay.executor, relay.withdrawer, portal.multiStepExecutor]) {
        expect(await portal.getPublicTokenBalance(EthAddress.fromString(address.toString()))).toBe(0n);
      }
    },
    TIMEOUT,
  );

  it(
    'releases a withdrawal from a second portal of the version, in its token',
    async () => {
      const { receipt, requestId } = await depositAndBurn(secondPortal, DAVE);
      await rollupSetup.waitForReceiptProven(receipt);
      await relay.waitForExecution(requestId);

      expect(await secondPortal.getPublicTokenBalance(DAVE)).toBe(PAYOUT);
      expect(await secondPortal.getPublicTokenBalance(FEE_JAR)).toBe(WITHDRAWAL_FEE);
      expect(await secondPortal.getPortalBalance()).toBe(PROVER_TIP);
      expect(await portal.getPublicTokenBalance(DAVE)).toBe(0n);
    },
    TIMEOUT,
  );

  it(
    "releases a withdrawal after the node pruned the burn's block",
    async () => {
      const { receipt, requestId } = await depositAndBurn(portal, CAROL);
      // The relayer has not polled since the burn, so it finds the request on a node without the burn's world state.
      await rollupSetup.pruneWorldStateHistoryPast(receipt.blockNumber!);
      expect(await relay.executed(requestId)).toBe(false);

      await relay.waitForExecution(requestId);
      expect(await portal.getPublicTokenBalance(CAROL)).toBe(PAYOUT);
    },
    TIMEOUT,
  );
});
