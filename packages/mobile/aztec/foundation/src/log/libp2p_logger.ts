import type { ComponentLogger, Logger } from '@libp2p/interface';

import type { LogLevel } from './log-levels.js';
import { logger } from './pino-logger.js';

/**
 * Creates a libp2p compatible logger that wraps our simple mobile logger.
 */
export function createLibp2pComponentLogger(namespace: string): ComponentLogger {
  return {
    forComponent: (component: string) => createLibp2pLogger(`${namespace}:${component}`),
  };
}

function createLibp2pLogger(component: string): Logger {
  const logIfEnabled = (level: LogLevel, message: string, ...args: unknown[]) => {
    if (!logger.isLevelEnabled(level)) {
      return;
    }
    logger[level](`[${component}] ${message}`, ...args);
  };

  const logFn = (message: string, ...args: unknown[]) => {
    logIfEnabled('trace', message, ...args);
  };

  return Object.assign(logFn, {
    enabled: logger.isLevelEnabled('debug'),
    error(message: string, ...args: unknown[]) {
      logIfEnabled('debug', `error: ${message}`, ...args);
    },
    debug(message: string, ...args: unknown[]) {
      logIfEnabled('debug', message, ...args);
    },
    info(message: string, ...args: unknown[]) {
      logIfEnabled('info', message, ...args);
    },
    warn(message: string, ...args: unknown[]) {
      logIfEnabled('warn', message, ...args);
    },
    trace(message: string, ...args: unknown[]) {
      logIfEnabled('trace', message, ...args);
    },
  });
}
