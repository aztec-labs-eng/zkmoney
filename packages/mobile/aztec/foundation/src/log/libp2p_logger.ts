import type { ComponentLogger, Logger } from '@libp2p/interface';

import type { LogLevel } from './log-levels.js';
import { type LoggerBindings, createLogger as createFoundationLogger } from './pino-logger.js';

/**
 * Creates a libp2p compatible logger that wraps our foundation logger.
 * This adapter implements the ComponentLogger interface required by libp2p.
 * @param namespace - Base namespace for the logger
 * @param bindings - Optional bindings to pass to the logger (actor, instanceId)
 */
export function createLibp2pComponentLogger(namespace: string, bindings?: LoggerBindings): ComponentLogger {
  return {
    forComponent: (component: string) => createLibp2pLogger(`${namespace}:${component}`, bindings),
  };
}

function replaceFormatting(message: string) {
  if (!message?.replace) {
    return message;
  }
  return message.replace(/(%p|%a)/g, '%s');
}

function createLibp2pLogger(component: string, bindings?: LoggerBindings): Logger {
  const log = createFoundationLogger(component, bindings);

  const logIfEnabled = (level: LogLevel, message: string, ..._args: unknown[]) => {
    if (!log.isLevelEnabled(level)) {
      return;
    }
    log[level](replaceFormatting(message));
  };

  const logFn = (message: string, ..._args: unknown[]) => {
    logIfEnabled('trace', message);
  };

  return Object.assign(logFn, {
    enabled: log.isLevelEnabled('debug'),
    error(message: string, ..._args: unknown[]) {
      logIfEnabled('debug', `error: ${message}`);
    },
    debug(message: string, ..._args: unknown[]) {
      logIfEnabled('debug', message);
    },
    info(message: string, ..._args: unknown[]) {
      logIfEnabled('info', message);
    },
    warn(message: string, ..._args: unknown[]) {
      logIfEnabled('warn', message);
    },
    trace(message: string, ..._args: unknown[]) {
      logIfEnabled('trace', message);
    },
  });
}
