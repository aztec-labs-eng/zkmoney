import { redactedHttp } from '@obsidion/l1-contracts/redacted_http.js';

import { type Address, createPublicClient } from 'viem';

import type { ResolverConfig } from './config.js';
import { createStore } from './create_store.js';
import { type RunningGateway, startGateway } from './gateway.js';
import { createHandoverCache } from './handover_cache.js';
import { createRateLimiter } from './memory_rate_limiter.js';
import { readDepositSIPAFactory } from './registry_reads.js';
import type { ResolverTelemetry } from './resolver_telemetry.js';
import { importOperatorKeys } from './handover.js';

/** The CCIP gateway with its nonce store, rate limiter and handover cache. */
export type RunningGatewayService = {
  gateway: RunningGateway;
  stop: () => Promise<void>;
};

export async function runGateway(
  config: ResolverConfig,
  telemetry?: ResolverTelemetry,
): Promise<RunningGatewayService> {
  // First, so a runtime without native MLKEM1024-P384 refuses to boot before it opens anything.
  const operatorKeys = await importOperatorKeys(config.operatorPrivateKeys);
  const store = await createStore(config);
  try {
    const rateLimiter = await createRateLimiter(config.requestsPerHour, config.redisUrl, config.dbSchema);
    const handovers = createHandoverCache(config.redisUrl, config.dbSchema);
    const publicClient = createPublicClient({ transport: redactedHttp(config.l1RpcUrl) });
    const gateway = await readDepositSIPAFactory(publicClient, config.resolverAddress.toString() as Address)
      .then(depositSIPAFactory =>
        startGateway(
          config,
          { store, rateLimiter, publicClient, depositSIPAFactory, operatorKeys, handovers },
          { telemetry },
        ),
      )
      .catch(err => {
        rateLimiter.close();
        handovers.close();
        throw err;
      });
    return {
      gateway,
      stop: async () => {
        await gateway.close();
        rateLimiter.close();
        handovers.close();
        await store.close();
      },
    };
  } catch (err) {
    await store.close();
    throw err;
  }
}
