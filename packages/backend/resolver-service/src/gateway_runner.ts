import { createLogger } from '@aztec-labs/foundation/log';

import { redactedHttp } from '@obsidion/l1-contracts/redacted_http.js';

import { type Address, createPublicClient } from 'viem';

import type { ResolverConfig } from './config.js';
import { createStore } from './create_store.js';
import { type RunningGateway, startGateway } from './gateway.js';
import { scheduleHandoverIndex } from './handover_index.js';
import { createRateLimiter } from './memory_rate_limiter.js';
import { readDepositSIPAFactory } from './registry_reads.js';
import type { ResolverTelemetry } from './resolver_telemetry.js';
import { importOperatorKey } from './handover.js';

/** The CCIP gateway with its store and rate limiter, and in local mode the handover indexer on a timer. */
export type RunningGatewayService = {
  gateway: RunningGateway;
  stop: () => Promise<void>;
};

export async function runGateway(
  config: ResolverConfig,
  telemetry?: ResolverTelemetry,
): Promise<RunningGatewayService> {
  // First, so a runtime without native MLKEM1024-P384 refuses to boot before it opens anything.
  const operatorKey = await importOperatorKey(config.operatorPrivateKey);
  const store = await createStore(config);
  try {
    const rateLimiter = await createRateLimiter(config.requestsPerHour, config.redisUrl, config.dbSchema);
    const publicClient = createPublicClient({ transport: redactedHttp(config.l1RpcUrl) });
    const gateway = await Promise.all([
      readDepositSIPAFactory(publicClient, config.resolverAddress.toString() as Address),
      publicClient.getChainId(),
    ])
      .then(([depositSIPAFactory, chainId]) =>
        startGateway(
          config,
          { store, rateLimiter, publicClient, depositSIPAFactory, operatorKey, chainId: BigInt(chainId) },
          { telemetry },
        ),
      )
      .catch(err => {
        rateLimiter.close();
        throw err;
      });
    // Deployments run the indexer as its own scheduled Lambda.
    const indexer =
      config.mode === 'local'
        ? scheduleHandoverIndex({ config, publicClient, store, log: createLogger('oxide:resolver:indexer') })
        : undefined;
    return {
      gateway,
      stop: async () => {
        await gateway.close();
        await indexer?.stop();
        rateLimiter.close();
        await store.close();
      },
    };
  } catch (err) {
    await store.close();
    throw err;
  }
}
