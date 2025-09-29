/**
 * Simple logger implementation to replace pino-logger
 * This avoids the complex pino type issues while building
 */
const logLevels = {
    silent: 0,
    fatal: 10,
    error: 20,
    warn: 30,
    info: 40,
    verbose: 50,
    debug: 60,
    trace: 70,
};
class SimpleLogger {
    level = 'info';
    currentLevel = logLevels.info;
    constructor(name) {
        // Set level from environment or default to info
        const envLevel = globalThis.process?.env?.LOG_LEVEL || 'info';
        this.setLevel(envLevel);
    }
    setLevel(level) {
        this.level = level;
        this.currentLevel = logLevels[level] || logLevels.info;
    }
    log(level, obj, msg, ...args) {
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
        }
        else if (obj && typeof obj === 'object' && msg) {
            // log.info({ data }, "message")
            message = msg;
            logData = JSON.stringify(obj);
        }
        else if (obj && typeof obj === 'object' && !msg) {
            // log.info({ message: "text" }) or log.info(errorObject)
            if (obj.message) {
                message = obj.message;
            }
            else if (obj instanceof Error) {
                message = obj.message;
                logData = `Error: ${obj.stack || obj.message}`;
            }
            else {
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
    silent = ((obj, msg, ...args) => this.log('silent', obj, msg, ...args));
    fatal = ((obj, msg, ...args) => this.log('fatal', obj, msg, ...args));
    error = ((obj, msg, ...args) => this.log('error', obj, msg, ...args));
    warn = ((obj, msg, ...args) => this.log('warn', obj, msg, ...args));
    info = ((obj, msg, ...args) => this.log('info', obj, msg, ...args));
    verbose = ((obj, msg, ...args) => this.log('verbose', obj, msg, ...args));
    debug = ((obj, msg, ...args) => this.log('debug', obj, msg, ...args));
    trace = ((obj, msg, ...args) => this.log('trace', obj, msg, ...args));
}
// Global logger instance
let globalLogger = null;
export function createLogger(name) {
    return new SimpleLogger(name);
}
export const logger = createLogger('foundation');
// Export compatibility functions
export function getLogLevelFromFilters() {
    return 'info';
}
export const logFilters = {
    isLevelEnabled: () => true,
};
export default logger;
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoic2ltcGxlLWxvZ2dlci5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbIi4uLy4uL3NyYy9sb2cvc2ltcGxlLWxvZ2dlci50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQTs7O0dBR0c7QUFzQkgsTUFBTSxTQUFTLEdBQTZCO0lBQzFDLE1BQU0sRUFBRSxDQUFDO0lBQ1QsS0FBSyxFQUFFLEVBQUU7SUFDVCxLQUFLLEVBQUUsRUFBRTtJQUNULElBQUksRUFBRSxFQUFFO0lBQ1IsSUFBSSxFQUFFLEVBQUU7SUFDUixPQUFPLEVBQUUsRUFBRTtJQUNYLEtBQUssRUFBRSxFQUFFO0lBQ1QsS0FBSyxFQUFFLEVBQUU7Q0FDVixDQUFDO0FBRUYsTUFBTSxZQUFZO0lBQ1QsS0FBSyxHQUFXLE1BQU0sQ0FBQztJQUN0QixZQUFZLEdBQVcsU0FBUyxDQUFDLElBQUksQ0FBQztJQUU5QyxZQUFZLElBQWE7UUFDdkIsZ0RBQWdEO1FBQ2hELE1BQU0sUUFBUSxHQUFJLFVBQWtCLENBQUMsT0FBTyxFQUFFLEdBQUcsRUFBRSxTQUFTLElBQUksTUFBTSxDQUFDO1FBQ3ZFLElBQUksQ0FBQyxRQUFRLENBQUMsUUFBb0IsQ0FBQyxDQUFDO0lBQ3RDLENBQUM7SUFFRCxRQUFRLENBQUMsS0FBZTtRQUN0QixJQUFJLENBQUMsS0FBSyxHQUFHLEtBQUssQ0FBQztRQUNuQixJQUFJLENBQUMsWUFBWSxHQUFHLFNBQVMsQ0FBQyxLQUFLLENBQUMsSUFBSSxTQUFTLENBQUMsSUFBSSxDQUFDO0lBQ3pELENBQUM7SUFFTyxHQUFHLENBQUMsS0FBZSxFQUFFLEdBQVEsRUFBRSxHQUFZLEVBQUUsR0FBRyxJQUFXO1FBQ2pFLElBQUksU0FBUyxDQUFDLEtBQUssQ0FBQyxHQUFHLElBQUksQ0FBQyxZQUFZLEVBQUUsQ0FBQztZQUN6QyxPQUFPO1FBQ1QsQ0FBQztRQUVELE1BQU0sU0FBUyxHQUFHLElBQUksSUFBSSxFQUFFLENBQUMsV0FBVyxFQUFFLENBQUM7UUFDM0MsTUFBTSxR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