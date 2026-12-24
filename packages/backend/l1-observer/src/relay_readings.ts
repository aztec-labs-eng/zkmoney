import { createLogger } from '@aztec-labs/foundation/log';

import type { RelayStatsByLabel } from './relay.js';

const log = createLogger('oxide:l1-observer:relay');

const REQUEST_STATES = ['requested', 'run', 'claimed', 'expired', 'refunded'] as const;

/** One value of a label's relay stats. Its other fields are the dimensions of its metric. */
export interface RelayReading {
  reading: string;
  label: string;
  value: number;
  funder?: string;
  state?: (typeof REQUEST_STATES)[number];
  symbol?: string;
}

/**
 * Logs each relay reading as an event of its own. The metric filters of iac/modules/oxide-periphery/l1-observer make
 * the metrics of the relay alarms and the dashboard from these events.
 */
export function logRelayReadings(stats: RelayStatsByLabel): void {
  for (const reading of relayReadings(stats)) {
    log.info(`relay reading ${reading.reading} of label ${reading.label}`, { event: 'relay_reading', ...reading });
  }
}

/** Lists the readings that `stats` holds. An absent one gets no entry, so its metric keeps its last state. */
export function relayReadings(stats: RelayStatsByLabel): RelayReading[] {
  const readings: RelayReading[] = [];
  for (const [label, { balances, funding, requests, fees }] of stats) {
    const add = (reading: string, value: number, dimensions: Partial<RelayReading> = {}) =>
      readings.push({ reading, label, ...dimensions, value: rounded(value) });
    if (balances !== undefined) {
      add('relay_balance', balances.relay);
      add('fee_juice', balances.feeJuice);
    }
    if (funding !== undefined) {
      add('vault_remainder', funding.vaultRemainder);
      add('fee_pool', funding.feePoolBalance);
      for (const { funder, available, timeLeftSeconds } of funding.funders) {
        add('funder_available', available, { funder });
        add('funder_time_left', timeLeftSeconds, { funder });
      }
    }
    if (requests !== undefined) {
      for (const state of REQUEST_STATES) {
        add('requests', requests[state], { state });
      }
      add('requests_pending', requests.pending);
      add('requests_pending_oldest_age', requests.pendingOldestAgeSeconds);
      add('requests_unrefunded', requests.unrefunded);
      add('requests_locked', requests.locked);
      add('relay_cost', requests.cost);
    }
    if (fees !== undefined) {
      add('fee_pool_inflow', fees.feePool);
      for (const { symbol, amount } of fees.jar) {
        add('fee_jar_inflow', amount, { symbol });
      }
      if (fees.feeAssetPerUsd !== undefined) {
        add('fee_asset_per_usd', fees.feeAssetPerUsd);
      }
    }
  }
  return readings;
}

/** `value` to a millionth, so that the log holds no number in exponent form, which a metric filter may not read. */
function rounded(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
