import { makeFetch } from '../client/fetch.js';
import { createSafeJsonRpcClient } from '../client/safe_json_rpc_client.js';
import { createSafeJsonRpcServer, startHttpRpcServer, } from '../server/safe_json_rpc_server.js';
export async function createJsonRpcTestSetup(handler, schema, serverOptions = {}, clientOptions = {}) {
    const server = createSafeJsonRpcServer(handler, schema, serverOptions);
    const httpServer = await startHttpRpcServer(server, { host: '127.0.0.1' });
    const noRetryFetch = makeFetch([], true);
    const url = `http://127.0.0.1:${httpServer.port}`;
    const client = createSafeJsonRpcClient(url, schema, {
        fetch: noRetryFetch,
        ...clientOptions,
    });
    return { server, client, httpServer, url };
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW50ZWdyYXRpb24uanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi8uLi9zcmMvanNvbi1ycGMvdGVzdC9pbnRlZ3JhdGlvbi50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFHQSxPQUFPLEVBQUUsU0FBUyxFQUFFLE1BQU0sb0JBQW9CLENBQUM7QUFDL0MsT0FBTyxFQUFpQyx1QkFBdUIsRUFBRSxNQUFNLG1DQUFtQyxDQUFDO0FBQzNHLE9BQU8sRUFHTCx1QkFBdUIsRUFDdkIsa0JBQWtCLEdBQ25CLE1BQU0sbUNBQW1DLENBQUM7QUFTM0MsTUFBTSxDQUFDLEtBQUssVUFBVSxzQkFBc0IsQ0FDMUMsT0FBVSxFQUNWLE1BQXVCLEVBQ3ZCLGdCQUEwQyxFQUFFLEVBQzVDLGdCQUEwQyxFQUFFO0lBRTVDLE1BQU0sTUFBTSxHQUFHLHVCQUF1QixDQUFJLE9BQU8sRUFBRSxNQUFNLEVBQUUsYUFBYSxDQUFDLENBQUM7SUFDMUUsTUFBTSxVQUFVLEdBQUcsTUFBTSxrQkFBa0IsQ0FBQyxNQUFNLEVBQUUsRUFBRSxJQUFJLEVBQUUsV0FBVyxFQUFFLENBQUMsQ0FBQztJQUMzRSxNQUFNLFlBQVksR0FBRyxTQUFTLENBQUMsRUFBRSxFQUFFLElBQUksQ0FBQyxDQUFDO0lBQ3pDLE1BQU0sR0FBRyxHQUFHLG9CQUFvQixVQUFVLENBQUMsSUFBSSxFQUFFLENBQUM7SUFDbEQsTUFBTSxNQUFNLEdBQUcsdUJBQXVCLENBQUksR0FBRyxFQUFFLE1BQU0sRUFBRTtRQUNyRCxLQUFLLEVBQUUsWUFBWTtRQUNuQixHQUFHLGFBQWE7S0FDakIsQ0FBQyxDQUFDO0lBQ0gsT0FBTyxFQUFFLE1BQU0sRUFBRSxNQUFNLEVBQUUsVUFBVSxFQUFFLEdBQUcsRUFBRSxDQUFDO0FBQzdDLENBQUMifQ==