/**
 * Mobile logger implementation replacing pino.
 * Matches the upstream API surface (LoggerBindings, 2-arg createLogger, getBindings, etc.)
 * while using console.log instead of pino streams.
 */

import { getLogLevelFromFilters, parseLogLevelEnvVar } from './log-filters.js';
import type { LogLevel } from './log-levels.js';
import type { LogData, LogFn } from './log_fn.js';

/** Optional bindings to pass to createLogger for additional context. */
export type LoggerBindings = {
  /** Actor label shown in logs (e.g., 'MAIN', 'prover-node'). */
  actor?: string;
  /** Instance identifier for distinguishing multiple instances of the same component. */
  instanceId?: string;
};

type LogBindingsHandler = () => LoggerBindings | undefined;
const logBindingsHandlers: LogBindingsHandler[] = [];

export function addLogBindingsHandler(handler: LogBindingsHandler): void {
  logBindingsHandlers.push(handler);
}

export function removeLogBindingsHandler(handler: LogBindingsHandler) {
  const index = logBindingsHandlers.indexOf(handler);
  if (index !== -1) {
    logBindingsHandlers.splice(index, 1);
  }
}

function getBindingsFromHandlers(): LoggerBindings | undefined {
  for (const handler of logBindingsHandlers) {
    const bindings = handler();
    if (bindings) {
      return bindings;
    }
  }
  return undefined;
}

const logLevelValues: Record<LogLevel, number> = {
  silent: 0,
  fatal: 10,
  error: 20,
  warn: 30,
  info: 40,
  verbose: 50,
  debug: 60,
  trace: 70,
};

function isLevelEnabled(currentLevel: LogLevel, targetLevel: LogLevel): boolean {
  return logLevelValues[targetLevel] <= logLevelValues[currentLevel];
}

function formatErr(msg: string, err?: unknown): string {
  if (!err) {
    return msg;
  }
  if (err instanceof Error) {
    return `${msg}: ${err.stack || err.message}`;
  }
  return `${msg}: ${err}`;
}

export function createLogger(module: string, bindings?: LoggerBindings): Logger {
  module = module.replace(/^aztec:/, '');

  const resolvedBindings = { ...getBindingsFromHandlers(), ...bindings };
  const actor = resolvedBindings?.actor;
  const instanceId = resolvedBindings?.instanceId;

  const moduleLevel = getLogLevelFromFilters(logFilters, module) ?? logLevel;

  const prefix = [module, actor && `[${actor}]`, instanceId && `(${instanceId})`]
    .filter(Boolean)
    .join(' ');

  const logFn = (level: LogLevel, msg: string, data?: unknown) => {
    if (!isLevelEnabled(moduleLevel, level)) {
      return;
    }
    const tag = `${level.toUpperCase().padEnd(7)} ${prefix}`;
    const parts = data ? [tag, msg, data] : [tag, msg];
    switch (level) {
      case 'fatal':
      case 'error':
        console.error(...parts);
        break;
      case 'warn':
        console.warn(...parts);
        break;
      case 'debug':
      case 'trace':
        console.debug(...parts);
        break;
      default:
        console.log(...parts);
    }
  };

  return {
    silent: () => {},
    fatal: (msg: string, err?: unknown, data?: unknown) => logFn('fatal', formatErr(msg, err), data),
    error: (msg: string, err?: unknown, data?: unknown) => logFn('error', formatErr(msg, err), data),
    warn: (msg: string, data?: unknown) => logFn('warn', msg, data),
    info: (msg: string, data?: unknown) => logFn('info', msg, data),
    verbose: (msg: string, data?: unknown) => logFn('verbose', msg, data),
    debug: (msg: string, data?: unknown) => logFn('debug', msg, data),
    trace: (msg: string, data?: unknown) => logFn('trace', msg, data),
    level: moduleLevel,
    isLevelEnabled: (level: LogLevel) => isLevelEnabled(moduleLevel, level),
    module,
    createChild: (childModule: string) => createLogger(`${module}:${childModule}`, { actor, instanceId }),
    getBindings: () => ({ actor, instanceId }),
  };
}

/**
 * Returns a logger for the given module. If loggerOrBindings is already a Logger, returns it directly.
 * Otherwise, creates a new logger with the given module name and bindings.
 */
export function resolveLogger(module: string, loggerOrBindings?: Logger | LoggerBindings): Logger {
  if (loggerOrBindings && 'info' in loggerOrBindings) {
    return loggerOrBindings as Logger;
  }
  return createLogger(module, loggerOrBindings);
}

type LogDataHandler = (data: LogData) => LogData;
const logDataHandlers: LogDataHandler[] = [];

export function addLogDataHandler(handler: LogDataHandler): void {
  logDataHandlers.push(handler);
}

const defaultLogLevel: LogLevel = 'info';
const envLogLevel = typeof globalThis !== 'undefined' && (globalThis as any).process?.env?.LOG_LEVEL;
export const [logLevel, logFilters] = parseLogLevelEnvVar(envLogLevel, defaultLogLevel);

/**
 * Pino-compatible logger singleton stub for mobile.
 * The upstream libp2p_logger uses logger.child() -- we provide a minimal shim.
 */
export const logger = Object.assign(createLogger('foundation'), {
  child: (opts: Record<string, unknown>, extra?: { level?: LogLevel | string }) => {
    const module = (opts.module as string) ?? 'child';
    const bindings: LoggerBindings = {
      actor: opts.actor as string | undefined,
      instanceId: opts.instanceId as string | undefined,
    };
    return createLogger(module, bindings);
  },
});

/** Log function that accepts an exception object */
type ErrorLogFn = (msg: string, err?: unknown, data?: LogData) => void;

/**
 * Logger that supports multiple severity levels.
 */
export type Logger = { [K in Exclude<LogLevel, 'error'>]: LogFn } & { error: ErrorLogFn } & {
  level: LogLevel;
  isLevelEnabled: (level: LogLevel) => boolean;
  module: string;
  createChild: (childModule: string) => Logger;
  getBindings: () => LoggerBindings;
};

export function registerLoggingStream(_stream: any): void {
  // No-op on mobile (no pino multistream support)
}

export default logger;
