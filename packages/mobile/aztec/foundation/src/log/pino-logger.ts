/**
 * Simple logger implementation to replace pino-logger
 * This avoids the complex pino type issues while building
 */

export const LogLevels = ['silent', 'fatal', 'error', 'warn', 'info', 'verbose', 'debug', 'trace'] as const;

export type LogLevel = (typeof LogLevels)[number];

export interface Logger {
  silent: LogFn;
  fatal: LogFn;
  error: LogFn;
  warn: LogFn;
  info: LogFn;
  verbose: LogFn;
  debug: LogFn;
  trace: LogFn;
  level: string;
  isLevelEnabled(level: LogLevel): boolean;
}

// LogFn type that's compatible with both pino-style and simple console.log-style functions
// Uses `any` for maximum flexibility to support all calling patterns:
// - log("message")
// - log({ data })
// - log({ data }, "message")
// - (message: string) => void functions from bb-prover
export type LogFn = (msgOrObj: any, ...args: any[]) => void;

const logLevels: Record<LogLevel, number> = {
  silent: 0,
  fatal: 10,
  error: 20,
  warn: 30,
  info: 40,
  verbose: 50,
  debug: 60,
  trace: 70,
};

class SimpleLogger implements Logger {
  public level: string = 'info';
  private currentLevel: number = logLevels.info;

  constructor(name?: string) {
    // Set level from environment or default to info
    const envLevel = (globalThis as any).process?.env?.LOG_LEVEL || 'info';
    this.setLevel(envLevel as LogLevel);
  }

  setLevel(level: LogLevel) {
    this.level = level;
    this.currentLevel = logLevels[level] || logLevels.info;
  }

  private log(level: LogLevel, obj: any, msg?: string, ...args: any[]) {
    if (logLevels[level] > this.currentLevel) {
      return;
    }

    const timestamp = new Date().toISOString();
    const levelStr = level.toUpperCase().padEnd(7);
    
    let message = msg || '';
    let logData = '';
    
    // Handle different argument patterns
    if (typeof obj === 'string' && !msg) {
      // log.info("message")
      message = obj;
    } else if (obj && typeof obj === 'object' && msg) {
      // log.info({ data }, "message")
      message = msg;
      logData = JSON.stringify(obj);
    } else if (obj && typeof obj === 'object' && !msg) {
      // log.info({ message: "text" }) or log.info(errorObject)
      if (obj.message) {
        message = obj.message;
      } else if (obj instanceof Error) {
        message = obj.message;
        logData = `Error: ${obj.stack || obj.message}`;
      } else {
        logData = JSON.stringify(obj);
      }
    }

    // Simple console output
    if (typeof console !== 'undefined') {
      const parts = [timestamp, levelStr, message, logData].filter(Boolean);
      const fullMessage = parts.join(' ');
      
      switch (level) {
        case 'fatal':
        case 'error':
          console.error(fullMessage, ...args);
          break;
        case 'warn':
          console.warn(fullMessage, ...args);
          break;
        case 'debug':
        case 'trace':
          console.debug(fullMessage, ...args);
          break;
        default:
          console.log(fullMessage, ...args);
      }
    }
  }

  silent = ((obj: any, msg?: string, ...args: any[]) => this.log('silent', obj, msg, ...args)) as LogFn;
  fatal = ((obj: any, msg?: string, ...args: any[]) => this.log('fatal', obj, msg, ...args)) as LogFn;
  error = ((obj: any, msg?: string, ...args: any[]) => this.log('error', obj, msg, ...args)) as LogFn;
  warn = ((obj: any, msg?: string, ...args: any[]) => this.log('warn', obj, msg, ...args)) as LogFn;
  info = ((obj: any, msg?: string, ...args: any[]) => this.log('info', obj, msg, ...args)) as LogFn;
  verbose = ((obj: any, msg?: string, ...args: any[]) => this.log('verbose', obj, msg, ...args)) as LogFn;
  debug = ((obj: any, msg?: string, ...args: any[]) => this.log('debug', obj, msg, ...args)) as LogFn;
  trace = ((obj: any, msg?: string, ...args: any[]) => this.log('trace', obj, msg, ...args)) as LogFn;

  isLevelEnabled(level: LogLevel): boolean {
    return logLevels[level] <= this.currentLevel;
  }
}

// Global logger instance
let globalLogger: Logger | null = null;

export function createLogger(name?: string): Logger {
  return new SimpleLogger(name);
}

/**
 * Create a simple console logger that can be called as a function
 * Used by bb-prover which expects a simple (message: string) => void function
 */
export function createConsoleLogger(name?: string): ((msg: any, ...args: any[]) => void) & Logger {
  const logger = new SimpleLogger(name);
  
  // Create a callable function that also has logger methods
  const logFunction = function(msg: any, ...args: any[]) {
    if (typeof msg === 'string') {
      logger.info(msg, ...args);
    } else if (msg instanceof Error) {
      logger.error(msg, ...args);
    } else {
      logger.info(msg, ...args);
    }
  } as any;
  
  // Attach all logger methods to the function
  logFunction.silent = logger.silent;
  logFunction.fatal = logger.fatal;
  logFunction.error = logger.error;
  logFunction.warn = logger.warn;
  logFunction.info = logger.info;
  logFunction.verbose = logger.verbose;
  logFunction.debug = logger.debug;
  logFunction.trace = logger.trace;
  logFunction.level = logger.level;
  
  return logFunction;
}

export const logger = createLogger('foundation');

// Export compatibility functions
export function getLogLevelFromFilters(): LogLevel {
  return 'info';
}

export const logFilters = {
  isLevelEnabled: () => true,
};

export default logger; 