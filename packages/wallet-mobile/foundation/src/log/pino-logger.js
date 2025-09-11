import { createColors, isColorSupported } from 'colorette';
import isNode from 'detect-node';
// @ts-ignore - pino types may not be fully compatible
import { pino, symbols } from 'pino';
import { inspect } from 'util';
import { compactArray } from '../collection/array.js';
import { parseBooleanEnv } from '../config/index.js';
import { GoogleCloudLoggerConfig } from './gcloud-logger-config.js';
import { getLogLevelFromFilters, parseEnv } from './log-filters.js';
export function createLogger(module) {
    module = logNameHandlers.reduce((moduleName, handler) => handler(moduleName), module.replace(/^aztec:/, ''));
    const pinoLogger = logger.child({ module }, { level: getLogLevelFromFilters(logFilters, module) });
    // We check manually for isLevelEnabled to avoid calling processLogData unnecessarily.
    // Note that isLevelEnabled is missing from the browser version of pino.
    const logFn = (level, msg, data) => isLevelEnabled(pinoLogger, level) && pinoLogger[level](processLogData(data ?? {}), msg);
    return {
        silent: () => { },
        // TODO(palla/log): Should we move err to data instead of the text message?
        /** Log as fatal. Use when an error has brought down the system. */
        fatal: (msg, err, data) => logFn('fatal', formatErr(msg, err), data),
        /** Log as error. Use for errors in general. */
        error: (msg, err, data) => logFn('error', formatErr(msg, err), data),
        /** Log as warn. Use for when we stray from the happy path. */
        warn: (msg, data) => logFn('warn', msg, data),
        /** Log as info. Use for providing an operator with info on what the system is doing. */
        info: (msg, data) => logFn('info', msg, data),
        /** Log as verbose. Use for when we need additional insight on what a subsystem is doing. */
        verbose: (msg, data) => logFn('verbose', msg, data),
        /** Log as debug. Use for when we need debugging info to troubleshoot an issue on a specific component. */
        debug: (msg, data) => logFn('debug', msg, data),
        /** Log as trace. Use for when we want to denial-of-service any recipient of the logs. */
        trace: (msg, data) => logFn('trace', msg, data),
        level: pinoLogger.level,
        /** Whether the given level is enabled for this logger. */
        isLevelEnabled: (level) => isLevelEnabled(pinoLogger, level),
        /** Module name for the logger. */
        module,
    };
}
const logDataHandlers = [];
export function addLogDataHandler(handler) {
    logDataHandlers.push(handler);
}
function processLogData(data) {
    return logDataHandlers.reduce((accum, handler) => handler(accum), data);
}
const logNameHandlers = [];
export function addLogNameHandler(handler) {
    logNameHandlers.push(handler);
}
export function removeLogNameHandler(handler) {
    const index = logNameHandlers.indexOf(handler);
    if (index !== -1) {
        logNameHandlers.splice(index, 1);
    }
}
/** Creates all loggers within the given callback with the suffix appended to the module name. */
export async function withLogNameSuffix(suffix, callback) {
    const logNameHandler = (module) => `${module}:${suffix}`;
    addLogNameHandler(logNameHandler);
    const result = await callback();
    removeLogNameHandler(logNameHandler);
    return result;
}
// Patch isLevelEnabled missing from pino/browser.
function isLevelEnabled(logger, level) {
    return typeof logger.isLevelEnabled === 'function'
        ? logger.isLevelEnabled(level)
        : logger.levels.values[level] >= logger.levels.values[logger.level];
}
// Load log levels from environment variables.
const defaultLogLevel = process.env.NODE_ENV === 'test' ? 'silent' : 'info';
export const [logLevel, logFilters] = parseEnv(process.env.LOG_LEVEL, defaultLogLevel);
// Define custom logging levels for pino.
const customLevels = { verbose: 25 };
// Global pino options, tweaked for google cloud if running there.
const useGcloudLogging = parseBooleanEnv(process.env['USE_GCLOUD_LOGGING']);
const redactedPaths = [
    'validatorPrivateKeys',
    // for both the validator and the prover
    'publisherPrivateKey',
    'peerIdPrivateKey',
    // bot keys
    'l1PrivateKey',
    'senderPrivateKey',
    'recipientEncryptionSecret',
    // blob sink
    'l1ConsensusHostApiKeys',
    // sensitive options used in the CLI
    'privateKey',
    'mnemonic',
    'l1Mnemonic',
    'l1PrivateKey',
];
const pinoOpts = {
    customLevels,
    messageKey: 'msg',
    useOnlyCustomLevels: false,
    level: logLevel,
    redact: {
        paths: [
            ...redactedPaths,
            ...redactedPaths.map(p => `config.${p}`),
            ...redactedPaths.map(p => `cfg.${p}`),
            ...redactedPaths.map(p => `options.${p}`),
            ...redactedPaths.map(p => `opts.${p}`),
        ],
    },
    ...(useGcloudLogging ? GoogleCloudLoggerConfig : {}),
};
export const levels = {
    labels: { ...pino.levels.labels, ...Object.fromEntries(Object.entries(customLevels).map(e => e.reverse())) },
    values: { ...pino.levels.values, ...customLevels },
};
// Transport options for pretty logging to stderr via pino-pretty.
const colorEnv = process.env['FORCE_COLOR'];
const useColor = colorEnv === undefined ? isColorSupported : parseBooleanEnv(colorEnv);
const { bold, reset } = createColors({ useColor });
export const pinoPrettyOpts = {
    destination: 2,
    sync: true,
    colorize: useColor,
    ignore: 'module,pid,hostname,trace_id,span_id,trace_flags,severity',
    messageFormat: `${bold('{module}')} ${reset('{msg}')}`,
    customLevels: 'fatal:60,error:50,warn:40,info:30,verbose:25,debug:20,trace:10',
    customColors: 'fatal:bgRed,error:red,warn:yellow,info:green,verbose:magenta,debug:blue,trace:gray',
    minimumLevel: 'trace',
    singleLine: !parseBooleanEnv(process.env['LOG_MULTILINE']),
};
const prettyTransport = {
    target: 'pino-pretty',
    options: pinoPrettyOpts,
    level: 'trace',
};
// Transport for vanilla stdio logging as JSON.
const stdioTransport = {
    target: 'pino/file',
    options: { destination: 2 },
    level: 'trace',
};
// Transport for OpenTelemetry logging. While defining this here is an abstraction leakage since this
// should live in the telemetry-client, it is necessary to ensure that the logger is initialized with
// the correct transport. Tweaking transports of a live pino instance is tricky, and creating a new instance
// would mean that all child loggers created before the telemetry-client is initialized would not have
// this transport configured. Note that the target is defined as the export in the telemetry-client,
// since pino will load this transport separately on a worker thread, to minimize disruption to the main loop.
const otlpEndpoint = process.env['OTEL_EXPORTER_OTLP_LOGS_ENDPOINT'];
const otlpEnabled = !!otlpEndpoint && !useGcloudLogging;
const otelOpts = { levels };
const otelTransport = {
    target: '@aztec/telemetry-client/otel-pino-stream',
    options: otelOpts,
    level: 'trace',
};
function makeLogger() {
    if (!isNode) {
        // We are on the browser.
        return pino({ ...pinoOpts, browser: { asObject: false } });
    }
    // If running in a child process then cancel this if statement section by uncommenting below
    // else if (false) {
    else if (process.env.JEST_WORKER_ID) {
        // We are on jest, so we need sync logging and stream to stderr.
        // We expect jest/setup.mjs to kick in later and replace set up a pretty logger,
        // but if for some reason it doesn't, at least we're covered with a default logger.
        return pino(pinoOpts, pino.destination(2));
    }
    else {
        // Regular nodejs with transports on worker thread, using pino-pretty for console logging if LOG_JSON
        // is not set, and an optional OTLP transport if the OTLP endpoint is set.
        const targets = compactArray([
            parseBooleanEnv(process.env.LOG_JSON) ? stdioTransport : prettyTransport,
            otlpEnabled ? otelTransport : undefined,
        ]);
        return pino(pinoOpts, pino.transport({ targets, levels: levels.values }));
    }
}
export const logger = makeLogger();
// Log the logger configuration.
logger.verbose({
    module: 'logger',
    ...logFilters.reduce((accum, [module, level]) => ({ ...accum, [`log.${module}`]: level }), {}),
}, isNode
    ? `Logger initialized with level ${logLevel}` + (otlpEnabled ? ` with OTLP exporter to ${otlpEndpoint}` : '')
    : `Browser console logger initialized with level ${logLevel}`);
/**
 * Overwrites the logging stream with a different destination.
 * Used by jest/setup.mjs to set up a pretty logger.
 */
export function overwriteLoggingStream(stream) {
    logger[symbols.streamSym] = stream;
}
/**
 * Registers an additional destination to the pino logger.
 * Use only when working with destinations, not worker transports.
 */
export function registerLoggingStream(stream) {
    logger.verbose({ module: 'logger' }, `Registering additional logging stream`);
    const original = logger[symbols.streamSym];
    const destination = original
        ? pino.multistream([
            // Set streams to lowest logging level, and control actual logging from the parent logger
            // otherwise streams default to info and refuse to log anything below that.
            { level: 'trace', stream: original },
            { level: 'trace', stream },
        ], { levels: levels.values })
        : stream;
    logger[symbols.streamSym] = destination;
}
/**
 * Concatenates a log message and an exception.
 * @param msg - Log message
 * @param err - Error to log
 * @returns A string with both the log message and the error message.
 */
function formatErr(msg, err) {
    return err ? `${msg}: ${inspect(err)}` : msg;
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoicGluby1sb2dnZXIuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJwaW5vLWxvZ2dlci50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxPQUFPLEVBQUUsWUFBWSxFQUFFLGdCQUFnQixFQUFFLE1BQU0sV0FBVyxDQUFDO0FBQzNELE9BQU8sTUFBTSxNQUFNLGFBQWEsQ0FBQztBQUNqQyxzREFBc0Q7QUFDdEQsT0FBTyxFQUFFLElBQUksRUFBRSxPQUFPLEVBQUUsTUFBTSxNQUFNLENBQUM7QUFFckMsT0FBTyxFQUFFLE9BQU8sRUFBRSxNQUFNLE1BQU0sQ0FBQztBQUUvQixPQUFPLEVBQUUsWUFBWSxFQUFFLE1BQU0sd0JBQXdCLENBQUM7QUFDdEQsT0FBTyxFQUFlLGVBQWUsRUFBRSxNQUFNLG9CQUFvQixDQUFDO0FBQ2xFLE9BQU8sRUFBRSx1QkFBdUIsRUFBRSxNQUFNLDJCQUEyQixDQUFDO0FBQ3BFLE9BQU8sRUFBRSxzQkFBc0IsRUFBRSxRQUFRLEVBQUUsTUFBTSxrQkFBa0IsQ0FBQztBQUlwRSxNQUFNLFVBQVUsWUFBWSxDQUFDLE1BQWM7SUFDekMsTUFBTSxHQUFHLGVBQWUsQ0FBQyxNQUFNLENBQUMsQ0FBQyxVQUFVLEVBQUUsT0FBTyxFQUFFLEVBQUUsQ0FBQyxPQUFPLENBQUMsVUFBVSxDQUFDLEVBQUUsTUFBTSxDQUFDLE9BQU8sQ0FBQyxTQUFTLEVBQUUsRUFBRSxDQUFDLENBQUMsQ0FBQztJQUM3RyxNQUFNLFVBQVUsR0FBRyxNQUFNLENBQUMsS0FBSyxDQUFDLEVBQUUsTUFBTSxFQUFFLEVBQUUsRUFBRSxLQUFLLEVBQUUsc0JBQXNCLENBQUMsVUFBVSxFQUFFLE1BQU0sQ0FBQyxFQUFFLENBQUMsQ0FBQztJQUVuRyxzRkFBc0Y7SUFDdEYsd0VBQXdFO0lBQ3hFLE1BQU0sS0FBSyxHQUFHLENBQUMsS0FBZSxFQUFFLEdBQVcsRUFBRSxJQUFjLEVBQUUsRUFBRSxDQUM3RCxjQUFjLENBQUMsVUFBVSxFQUFFLEtBQUssQ0FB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