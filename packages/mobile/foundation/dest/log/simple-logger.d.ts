/**
 * Simple logger implementation to replace pino-logger
 * This avoids the complex pino type issues while building
 */
export type LogLevel = 'silent' | 'fatal' | 'error' | 'warn' | 'info' | 'verbose' | 'debug' | 'trace';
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
}
export type LogFn = {
    (msg: string, ...args: any[]): void;
    (obj: object, msg?: string, ...args: any[]): void;
    (obj: unknown, msg?: string, ...args: any[]): void;
};
export declare function createLogger(name?: string): Logger;
export declare const logger: Logger;
export declare function getLogLevelFromFilters(): LogLevel;
export declare const logFilters: {
    isLevelEnabled: () => boolean;
};
export default logger;
//# sourceMappingURL=simple-logger.d.ts.map