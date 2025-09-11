import { getLogLevelFromFilters } from './log-filters.js';
import { logFilters, logger } from './pino-logger.js';
/**
 * Creates a libp2p compatible logger that wraps our pino logger.
 * This adapter implements the ComponentLogger interface required by libp2p.
 */
export function createLibp2pComponentLogger(namespace) {
    return {
        forComponent: (component) => createLibp2pLogger(`${namespace}:${component}`),
    };
}
// Lipp2p libraries use arbitrary string substitutions, so we need to replace them with %s, this is slow so avoid doing it unless trace debugging
function replaceFormatting(message) {
    // Message can sometimes not be a string, e.g. an error object, just return it as is
    if (!message?.replace) {
        return message;
    }
    return message.replace(/(%p|%a)/g, '%s');
}
function createLibp2pLogger(component) {
    // Create a direct pino logger instance for libp2p that supports string interpolation
    const log = logger.child({ module: component }, { level: getLogLevelFromFilters(logFilters, component) });
    const logIfEnabled = (level, message, ...args) => {
        if (!log.isLevelEnabled(level)) {
            return;
        }
        log[level](replaceFormatting(message), ...formatArgs(message, args));
    };
    // Default log level is trace as this is super super noisy
    const logFn = (message, ...args) => {
        logIfEnabled('trace', message, ...args);
    };
    return Object.assign(logFn, {
        enabled: log.isLevelEnabled('debug'),
        error(message, ...args) {
            // We write error outputs as debug as they are often expected, e.g. connection errors can happen in happy paths
            logIfEnabled('debug', `error: ${message}`, ...args);
        },
        debug(message, ...args) {
            logIfEnabled('debug', message, ...args);
        },
        info(message, ...args) {
            logIfEnabled('info', message, ...args);
        },
        warn(message, ...args) {
            logIfEnabled('warn', message, ...args);
        },
        trace(message, ...args) {
            logIfEnabled('trace', message, ...args);
        },
    });
}
function formatArgs(message, args) {
    if (!args) {
        return args;
    }
    return args.map(arg => {
        if (typeof arg === 'object' &&
            arg &&
            'err' in arg &&
            arg.err instanceof Error &&
            'type' in arg.err &&
            arg.err.type === 'AbortError') {
            delete arg.err; // Remove the AbortError from the logs
        }
        return arg;
    });
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoibGlicDJwX2xvZ2dlci5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbImxpYnAycF9sb2dnZXIudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBRUEsT0FBTyxFQUFFLHNCQUFzQixFQUFFLE1BQU0sa0JBQWtCLENBQUM7QUFFMUQsT0FBTyxFQUFFLFVBQVUsRUFBRSxNQUFNLEVBQUUsTUFBTSxrQkFBa0IsQ0FBQztBQUV0RDs7O0dBR0c7QUFDSCxNQUFNLFVBQVUsMkJBQTJCLENBQUMsU0FBaUI7SUFDM0QsT0FBTztRQUNMLFlBQVksRUFBRSxDQUFDLFNBQWlCLEVBQUUsRUFBRSxDQUFDLGtCQUFrQixDQUFDLEdBQUcsU0FBUyxJQUFJLFNBQVMsRUFBRSxDQUFDO0tBQ3JGLENBQUM7QUFDSixDQUFDO0FBRUQsaUpBQWlKO0FBQ2pKLFNBQVMsaUJBQWlCLENBQUMsT0FBZTtJQUN4QyxvRkFBb0Y7SUFDcEYsSUFBSSxDQUFDLE9BQU8sRUFBRSxPQUFPLEVBQUUsQ0FBQztRQUN0QixPQUFPLE9BQU8sQ0FBQztJQUNqQixDQUFDO0lBRUQsT0FBTyxPQUFPLENBQUMsT0FBTyxDQUFDLFVBQVUsRUFBRSxJQUFJLENBQUMsQ0FBQztBQUMzQyxDQUFDO0FBRUQsU0FBUyxrQkFBa0IsQ0FBQyxTQUFpQjtJQUMzQyxxRkFBcUY7SUFDckYsTUFBTSxHQUFHLEdBQUcsTUFBTSxDQUFDLEtBQUssQ0FBQyxFQUFFLE1BQU0sRUFBRSxTQUFTLEVBQUUsRUFBRSxFQUFFLEtBQUssRUFBRSxzQkFBc0IsQ0FBQyxVQUFVLEVBQUUsU0FBUyxDQUFDLEVBQUUsQ0FBQyxDQUFDO0lBRTFHLE1BQU0sWUFBWSxHQUFHLENBQUMsS0FBZSxFQUFFLE9BQWUsRUFBRSxHQUFHLElBQWUsRUFBRSxFQUFFO1FBQzVFLElBQUksQ0FBQyxHQUFHLENBQUMsY0FBYyxDQUFDLEtBQUssQ0FBQyxFQUFFLENBQUM7WUFDL0IsT0FBTztRQUNULENBQUM7UUFFRCxHQUFHLENBQUMsS0FBSyxDQUFDLENBQUMsaUJBQWlCLENBQUMsT0FBTyxDQUFDLEVBQUUsR0FBRyxVQUFVLENBQUMsT0FBTyxFQUFFLElBQUksQ0FBQyxDQUFDLENBQUM7SUFDdkUsQ0FBQyxDQUFDO0lBRUYsMERBQTBEO0lBQzFELE1BQU0sS0FBSyxHQUFHLENBQUMsT0FBZSxFQUFFLEdBQUcsSUFBZSxFQUFFLEVBQUU7UUFDcEQsWUFBWSxDQUFDLE9BQU8sRUFBRSxPQUFPLEVBQUUsR0FBRyxJQUFJLENBQUMsQ0FBQztJQUMxQyxDQUFDLENBQUM7SUFFRixPQUFPLE1BQU0sQ0FBQyxNQUFNLENBQUMsS0FBSyxFQUFFO1FBQzFCLE9BQU8sRUFBRSxHQUFHLENBQUMsY0FBYyxDQUFDLE9BQU8sQ0FBQztRQUNwQyxLQUFLLENBQUMsT0FBZSxFQUFFLEdBQUcsSUFBZTtZQUN2QywrR0FBK0c7WUFDL0csWUFBWSxDQUFDLE9BQU8sRUFBRSxVQUFVLE9BQU8sRUFBRSxFQUFFLEdBQUcsSUFBSSxDQUFDLENBQUM7UUFDdEQsQ0FBQztRQUVELEtBQUssQ0FBQyxPQUFlLEVBQUUsR0FBRyxJQUFlO1lBQ3ZDLFlBQVksQ0FBQyxPQUFPLEVBQUUsT0FBTyxFQUFFLEdBQUcsSUFBSSxDQUFDLENBQUM7UUFDMUMsQ0FBQztRQUVELElBQUksQ0FBQyxPQUFlLEVBQUUsR0FBRyxJQUFlO1lBQ3RDLFlBQVksQ0FBQyxNQUFNLEVBQUUsT0FBTyxFQUFFLEdBQUcsSUFBSSxDQUFDLENBQUM7UUFDekMsQ0FBQztRQUVELElBQUksQ0FBQyxPQUFlLEVBQUUsR0FBRyxJQUFlO1lBQ3RDLFlBQVksQ0FBQyxNQUFNLEVBQUUsT0FBTyxFQUFFLEdBQUcsSUFBSSxDQUFDLENBQUM7UUFDekMsQ0FBQztRQUVELEtBQUssQ0FBQyxPQUFlLEVBQUUsR0FBRyxJQUFlO1lBQ3ZDLFlBQVksQ0FBQyxPQUFPLEVBQUUsT0FBTyxFQUFFLEdBQUcsSUFBSSxDQUFDLENBQUM7UUFDMUMsQ0FBQztLQUNGLENBQUMsQ0FBQztBQUNMLENBQUM7QUFFRCxTQUFTLFVBQVUsQ0FBQyxPQUFlLEVBQUUsSUFBZTtJQUNsRCxJQUFJLENBQUMsSUFBSSxFQUFFLENBQUM7UUFDVixPQUFPLElBQUksQ0FBQztJQUNkLENBQUM7SUFDRCxPQUFPLElBQUksQ0FBQyxHQUFHLENBQUMsR0FBRyxDQUFDLEVBQUU7UUFDcEIsSUFDRSxPQUFPLEdBQUcsS0FBSyxRQUFRO1lBQ3ZCLEdBQUc7WUFDSCxLQUFLLElBQUksR0FBRztZQUNaLEdBQUcsQ0FBQyxHQUFHLFlBQVksS0FBSztZQUN4QixNQUFNLElBQUksR0FBRyxDQUFDLEdBQUc7WUFDakIsR0FBRyxDQUFDLEdBQUcsQ0FBQyxJQUFJLEtBQUssWUFBWSxFQUM3QixDQUFDO1lBQ0QsT0FBTyxHQUFHLENBQUMsR0FBRyxDQUFDLENBQUMsc0NBQXNDO1FBQ3hELENBQUM7UUFDRCxPQUFPLEdBQUcsQ0FBQztJQUNiLENBQUMsQ0FBQyxDQUFDO0FBQ0wsQ0FBQyJ9