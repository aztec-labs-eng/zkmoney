import { format } from 'util';
import { createLogger } from '../../log/pino-logger.js';
import { promiseWithResolvers } from '../../promise/utils.js';
import { schemaHasMethod } from '../../schemas/api.js';
import { jsonStringify } from '../convert.js';
import { defaultFetch } from './fetch.js';
// batch window of 0 would capture all requests in the current sync iteration of the event loop
// and send them all at once in a single batch
// minimal latency
const DEFAULT_BATCH_WINDOW_MS = 0;
// the maximum size of a batched request
const DEFAULT_MAX_BATCH_SIZE = 100;
// 10 mb
const DEFAULT_MAX_REQUESTY_BODY_SIZE = 10 * 1024 * 1024;
// expose helpful information on the RPC clients such that we can recognize them later
const SEND_BATCH = Symbol('JsonRpcClient.sendBatch');
const CLIENT_ID = Symbol('JsonRpcClient.clientId');
let nextClientId = 1;
// keep a reference to clients so that we can force send a batch
const clients = new Map();
/**
 * Creates a Proxy object that delegates over RPC and validates outputs against a given schema.
 * The server is expected to be a JsonRpcServer.
 * @param host - The host URL.
 * @param schema - The api schema to validate returned data against.
 * @param fetch - The fetch implementation to use.
 */
export function createSafeJsonRpcClient(host, schema, config = {}) {
    const fetch = config.fetch ?? defaultFetch;
    const log = config.log ?? createLogger('json-rpc:client');
    const { namespaceMethods = false, batchWindowMS = DEFAULT_BATCH_WINDOW_MS, maxBatchSize = DEFAULT_MAX_BATCH_SIZE, maxRequestBodySize = DEFAULT_MAX_REQUESTY_BODY_SIZE, } = config;
    let id = 0;
    let sendBatchTimeoutHandle;
    const queue = [];
    const sendBatch = async () => {
        if (sendBatchTimeoutHandle !== undefined) {
            clearTimeout(sendBatchTimeoutHandle);
            sendBatchTimeoutHandle = undefined;
        }
        const rpcCalls = [];
        let bodySize = 0;
        while (queue.length > 0 && rpcCalls.length < maxBatchSize && bodySize < maxRequestBodySize) {
            const item = queue[0];
            if (!item) {
                break;
            }
            const tmpBodySize = bodySize + item.encodedLength;
            if (tmpBodySize >= maxRequestBodySize) {
                break;
            }
            bodySize = tmpBodySize;
            queue.shift();
            rpcCalls.push(item);
        }
        // no-op
        if (rpcCalls.length === 0) {
            return;
        }
        // schedule another call if there are more items to send
        if (queue.length > 0) {
            // eslint-disable-next-line @typescript-eslint/no-misused-promises
            sendBatchTimeoutHandle = setTimeout(sendBatch, batchWindowMS);
        }
        log.debug(`Executing JSON-RPC batch of size: ${rpcCalls.length} body size: ${bodySize} bytes`, {
            methods: rpcCalls.map(({ request }) => request.method),
        });
        try {
            const { response, headers } = await fetch(host, rpcCalls.map(({ request }) => request));
            if (config.onResponse) {
                await config.onResponse({ response, headers });
            }
            if (!Array.isArray(response) || response.length !== rpcCalls.length) {
                log.warn(`Invalid response received from JSON-RPC server. Expected array of responses of length ${rpcCalls.length}`, { response });
                for (let i = 0; i < rpcCalls.length; i++) {
                    const { request, deferred } = rpcCalls[i];
                    deferred.resolve({
                        id: request.id,
                        jsonrpc: '2.0',
                        error: {
                            code: -32000,
                            data: response,
                            message: response.message ?? 'Failed request',
                        },
                    });
                }
            }
            else {
                for (let i = 0; i < response.length; i++) {
                    const resp = response[i];
                    const { request, deferred } = rpcCalls[i];
                    if (resp.id !== request.id) {
                        log.warn(`Invalid response received at index ${i} from JSON-RPC server: id mismatch`, {
                            requestMethod: request.method,
                            requestId: request.id,
                            responseId: resp.id,
                        });
                        deferred.resolve({
                            id: request.id,
                            jsonrpc: '2.0',
                            error: {
                                code: -32001,
                                data: resp,
                                message: 'RPC id mismatch',
                            },
                        });
                    }
                    else {
                        deferred.resolve(resp);
                    }
                }
            }
        }
        catch (err) {
            log.warn(`Failed to fetch from the remote server`, err);
            for (let i = 0; i < rpcCalls.length; i++) {
                const { request, deferred } = rpcCalls[i];
                deferred.resolve({
                    id: request.id,
                    jsonrpc: '2.0',
                    error: {
                        code: -32000,
                        data: err,
                        message: err.message ?? 'Failed request',
                    },
                });
            }
        }
    };
    const request = async (methodName, params) => {
        if (!schemaHasMethod(schema, methodName)) {
            throw new Error(`Unspecified method ${methodName} in client schema`);
        }
        const method = namespaceMethods ? `${namespaceMethods}_${methodName}` : methodName;
        const body = { jsonrpc: '2.0', id: id++, method, params };
        const deferred = promiseWithResolvers();
        const encodedLength = jsonStringify(body).length;
        if (encodedLength >= maxRequestBodySize) {
            throw new Error(`Request body too large: ${encodedLength}`);
        }
        queue.push({ request: body, deferred, encodedLength });
        if (sendBatchTimeoutHandle === undefined) {
            // eslint-disable-next-line @typescript-eslint/no-misused-promises
            sendBatchTimeoutHandle = setTimeout(sendBatch, batchWindowMS);
        }
        log.debug(format(`request`, method, params));
        const response = await deferred.promise;
        log.debug(format(`result`, method, response));
        if ('error' in response) {
            throw new Error(response.error.message, { cause: response.error });
        }
        // TODO(palla/schemas): Find a better way to handle null responses (JSON.stringify(null) is string "null").
        if ([null, undefined, 'null', 'undefined'].includes(response.result)) {
            return;
        }
        return schema[methodName].returnType().parseAsync(response.result);
    };
    const clientId = nextClientId++;
    const proxy = { [CLIENT_ID]: clientId, [SEND_BATCH]: sendBatch };
    for (const method of Object.keys(schema)) {
        // attach the clientId to the promise so that if we want to trigger a batch immediately, we can do that
        proxy[method] = (...params) => Object.assign(request(method, params), { [CLIENT_ID]: clientId });
    }
    clients.set(clientId, new WeakRef(proxy));
    return proxy;
}
/**
 * Triggers a batch to be sent immediately
 */
export async function batch(values) {
    const clientIdsSeen = new Set();
    await Promise.allSettled(values.map(val => {
        if (typeof val === 'object' && val && Object.hasOwn(val, CLIENT_ID)) {
            const clientId = val[CLIENT_ID];
            if (typeof clientId === 'number') {
                if (clientIdsSeen.has(clientId)) {
                    return;
                }
                clientIdsSeen.add(clientId);
                const client = clients.get(clientId)?.deref();
                if (client) {
                    return client[SEND_BATCH]();
                }
            }
        }
    }));
    return Promise.all(values);
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoic2FmZV9qc29uX3JwY19jbGllbnQuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJzYWZlX2pzb25fcnBjX2NsaWVudC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxPQUFPLEVBQUUsTUFBTSxFQUFFLE1BQU0sTUFBTSxDQUFDO0FBRTlCLE9BQU8sRUFBZSxZQUFZLEVBQUUsTUFBTSwwQkFBMEIsQ0FBQztBQUNyRSxPQUFPLEVBQTZCLG9CQUFvQixFQUFFLE1BQU0sd0JBQXdCLENBQUM7QUFDekYsT0FBTyxFQUFxQyxlQUFlLEVBQUUsTUFBTSxzQkFBc0IsQ0FBQztBQUMxRixPQUFPLEVBQUUsYUFBYSxFQUFFLE1BQU0sZUFBZSxDQUFDO0FBQzlDLE9BQU8sRUFBcUIsWUFBWSxFQUFFLE1BQU0sWUFBWSxDQUFDO0FBRTdELCtGQUErRjtBQUMvRiw4Q0FBOEM7QUFDOUMsa0JBQWtCO0FBQ2xCLE1BQU0sdUJBQXVCLEdBQUcsQ0FBQyxDQUFDO0FBRWxDLHdDQUF3QztBQUN4QyxNQUFNLHNCQUFzQixHQUFHLEdBQUcsQ0FBQztBQUVuQyxRQUFRO0FBQ1IsTUFBTSw4QkFBOEIsR0FBRyxFQUFFLEdBQUcsSUFBSSxHQUFHLElBQUksQ0FBQztBQWtDeEQsc0ZBQXNGO0FBQ3RGLE1BQU0sVUFBVSxHQUFHLE1BQU0sQ0FBQyx5QkFBeUIsQ0FBQyxDQUFDO0FBQ3JELE1BQU0sU0FBUyxHQUFHLE1BQU0sQ0FBQyx3QkFBd0IsQ0FBQyxDQUFDO0FBRW5ELElBQUksWUFBWSxHQUFHLENBQUMsQ0FBQztBQUNyQixnRUFBZ0U7QUFDaEUsTUFBTSxPQUFPLEdBQUcsSUFBSSxHQUFHLEVBQTBELENBQUM7QUFFbEY7Ozs7OztHQU1HO0FBQ0gsTUFBTSxVQUFVLHVCQUF1QixDQUNyQyxJQUFZLEVBQ1osTUFBdUIsRUFDdkIsU0FBbUMsRUFBRTtJQUVyQyxNQUFNLEtBQUssR0FBRyxNQUFNLENBQUMsS0FBSyxJQUFJLFlBQVksQ0FBQztJQUMzQyxNQUFNLEdBQUcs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