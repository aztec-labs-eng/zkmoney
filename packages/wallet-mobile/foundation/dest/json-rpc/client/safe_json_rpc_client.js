import { format } from 'util';
import { createLogger } from '../../log/simple-logger.js';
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoic2FmZV9qc29uX3JwY19jbGllbnQuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi8uLi9zcmMvanNvbi1ycGMvY2xpZW50L3NhZmVfanNvbl9ycGNfY2xpZW50LnRzIl0sIm5hbWVzIjpbXSwibWFwcGluZ3MiOiJBQUFBLE9BQU8sRUFBRSxNQUFNLEVBQUUsTUFBTSxNQUFNLENBQUM7QUFFOUIsT0FBTyxFQUFlLFlBQVksRUFBRSxNQUFNLDRCQUE0QixDQUFDO0FBQ3ZFLE9BQU8sRUFBNkIsb0JBQW9CLEVBQUUsTUFBTSx3QkFBd0IsQ0FBQztBQUN6RixPQUFPLEVBQXFDLGVBQWUsRUFBRSxNQUFNLHNCQUFzQixDQUFDO0FBQzFGLE9BQU8sRUFBRSxhQUFhLEVBQUUsTUFBTSxlQUFlLENBQUM7QUFDOUMsT0FBTyxFQUFxQixZQUFZLEVBQUUsTUFBTSxZQUFZLENBQUM7QUFFN0QsK0ZBQStGO0FBQy9GLDhDQUE4QztBQUM5QyxrQkFBa0I7QUFDbEIsTUFBTSx1QkFBdUIsR0FBRyxDQUFDLENBQUM7QUFFbEMsd0NBQXdDO0FBQ3hDLE1BQU0sc0JBQXNCLEdBQUcsR0FBRyxDQUFDO0FBRW5DLFFBQVE7QUFDUixNQUFNLDhCQUE4QixHQUFHLEVBQUUsR0FBRyxJQUFJLEdBQUcsSUFBSSxDQUFDO0FBa0N4RCxzRkFBc0Y7QUFDdEYsTUFBTSxVQUFVLEdBQUcsTUFBTSxDQUFDLHlCQUF5QixDQUFDLENBQUM7QUFDckQsTUFBTSxTQUFTLEdBQUcsTUFBTSxDQUFDLHdCQUF3QixDQUFDLENBQUM7QUFFbkQsSUFBSSxZQUFZLEdBQUcsQ0FBQyxDQUFDO0FBQ3JCLGdFQUFnRTtBQUNoRSxNQUFNLE9BQU8sR0FBRyxJQUFJLEdBQUcsRUFBMEQsQ0FBQztBQUVsRjs7Ozs7O0dBTUc7QUFDSCxNQUFNLFVBQVUsdUJBQXVCLENBQ3JDLElBQVksRUFDWixNQUF1QixFQUN2QixTQUFtQyxFQUFFO0lBRXJDLE1BQU0sS0FBSyxHQUFHLE1BQU0sQ0FBQyxLQUFLLElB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