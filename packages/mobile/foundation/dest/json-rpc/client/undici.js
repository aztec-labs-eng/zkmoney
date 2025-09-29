import { Agent } from 'undici';
import { createLogger } from '../../log/simple-logger.js';
import { NoRetryError } from '../../retry/index.js';
import { jsonStringify } from '../convert.js';
const log = createLogger('json-rpc:json_rpc_client:undici');
export { Agent };
export function makeUndiciFetch(client = new Agent()) {
    return async (host, body, extraHeaders = {}, noRetry = false) => {
        log.trace(`JsonRpcClient.fetch: ${host}`, { host, body });
        let resp;
        try {
            resp = await client.request({
                method: 'POST',
                origin: new URL(host),
                path: '/',
                body: jsonStringify(body),
                headers: {
                    ...extraHeaders,
                    'content-type': 'application/json',
                },
            });
        }
        catch (err) {
            const errorMessage = `Error fetching from host ${host}: ${String(err)}`;
            throw new Error(errorMessage);
        }
        let responseJson;
        const responseOk = resp.statusCode >= 200 && resp.statusCode <= 299;
        try {
            responseJson = await resp.body.json();
        }
        catch {
            if (!responseOk) {
                throw new Error('HTTP ' + resp.statusCode);
            }
            throw new Error(`Failed to parse body as JSON: ${await resp.body.text()}`);
        }
        if (!responseOk) {
            const errorMessage = `Error ${resp.statusCode} response from server ${host}: ${responseJson}`;
            if (noRetry || (resp.statusCode >= 400 && resp.statusCode < 500)) {
                throw new NoRetryError(errorMessage);
            }
            else {
                throw new Error(errorMessage);
            }
        }
        const headers = new Headers();
        for (const [key, value] of Object.entries(resp.headers)) {
            if (typeof value === 'string') {
                headers.append(key, value);
            }
            else if (Array.isArray(value)) {
                for (const v of value) {
                    headers.append(key, v);
                }
            }
        }
        return {
            response: responseJson,
            headers,
        };
    };
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoidW5kaWNpLmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vLi4vc3JjL2pzb24tcnBjL2NsaWVudC91bmRpY2kudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsT0FBTyxFQUFFLEtBQUssRUFBbUIsTUFBTSxRQUFRLENBQUM7QUFFaEQsT0FBTyxFQUFFLFlBQVksRUFBRSxNQUFNLDRCQUE0QixDQUFDO0FBQzFELE9BQU8sRUFBRSxZQUFZLEVBQUUsTUFBTSxzQkFBc0IsQ0FBQztBQUNwRCxPQUFPLEVBQUUsYUFBYSxFQUFFLE1BQU0sZUFBZSxDQUFDO0FBRzlDLE1BQU0sR0FBRyxHQUFHLFlBQVksQ0FBQyxpQ0FBaUMsQ0FBQyxDQUFDO0FBRTVELE9BQU8sRUFBRSxLQUFLLEVBQUUsQ0FBQztBQUVqQixNQUFNLFVBQVUsZUFBZSxDQUFDLE1BQU0sR0FBRyxJQUFJLEtBQUssRUFBRTtJQUNsRCxPQUFPLEtBQUssRUFBRSxJQUFZLEVBQUUsSUFBYSxFQUFFLGVBQXVDLEVBQUUsRUFBRSxPQUFPLEdBQUcsS0FBSyxFQUFFLEVBQUU7UUFDdkcsR0FBRyxDQUFDLEtBQUssQ0FBQyx3QkFBd0IsSUFBSSxFQUFFLEVBQUUsRUFBRSxJQUFJLEVBQUUsSUFBSSxFQUFFLENBQUMsQ0FBQztRQUMxRCxJQUFJLElBQTZCLENBQUM7UUFDbEMsSUFBSSxDQUFDO1lBQ0gsSUFBSSxHQUFHLE1BQU0sTUFBTSxDQUFDLE9BQU8sQ0FBQztnQkFDMUIsTUFBTSxFQUFFLE1BQU07Z0JBQ2QsTUFBTSxFQUFFLElBQUksR0FBRyxDQUFDLElBQUksQ0FBQztnQkFDckIsSUFBSSxFQUFFLEdBQUc7Z0JBQ1QsSUFBSSxFQUFFLGFBQWEsQ0FBQyxJQUFJLENBQUM7Z0JBQ3pCLE9BQU8sRUFBRTtvQkFDUCxHQUFHLFlBQVk7b0JBQ2YsY0FBYyxFQUFFLGtCQUFrQjtpQkFDbkM7YUFDRixDQUFDLENBQUM7UUFDTCxDQUFDO1FBQUMsT0FBTyxHQUFHLEVBQUUsQ0FBQztZQUNiLE1BQU0sWUFBWSxHQUFHLDRCQUE0QixJQUFJLEtBQUssTUFBTSxDQUFDLEdBQUcsQ0FBQyxFQUFFLENBQUM7WUFDeEUsTUFBTSxJQUFJLEtBQUssQ0FBQyxZQUFZLENBQUMsQ0FBQztRQUNoQyxDQUFDO1FBRUQsSUFBSSxZQUFpQixDQUFDO1FBQ3RCLE1BQU0sVUFBVSxHQUFHLElBQUksQ0FBQyxVQUFVLElBQUksR0FBRyxJQUFJLElBQUksQ0FBQyxVQUFVLElBQUksR0FBRyxDQUFDO1FBQ3BFLElBQUksQ0FBQztZQUNILFlBQVksR0FBRyxNQUFNLElBQUksQ0FBQyxJQUFJLENBQUMsSUFBSSxFQUFFLENBQUM7UUFDeEMsQ0FBQztRQUFDLE1BQU0sQ0FBQztZQUNQLElBQUksQ0FBQyxVQUFVLEVBQUUsQ0FBQztnQkFDaEIsTUFBTSxJQUFJLEtBQUssQ0FBQyxPQUFPLEdBQUcsSUFBSSxDQUFDLFVBQVUsQ0FBQyxDQUFDO1lBQzdDLENBQUM7WUFDRCxNQUFNLElBQUksS0FBSyxDQUFDLGlDQUFpQyxNQUFNLElBQUksQ0FBQyxJQUFJLENBQUMsSUFBSSxFQUFFLEVBQUUsQ0FBQyxDQUFDO1FBQzdFLENBQUM7UUFFRCxJQUFJLENBQUMsVUFBVSxFQUFFLENBQUM7WUFDaEIsTUFBTSxZQUFZLEdBQUcsU0FBUyxJQUFJLENBQUMsVUFBVSx5QkFBeUIsSUFBSSxLQUFLLFlBQVksRUFBRSxDQUFDO1lBQzlGLElBQUksT0FBTyxJQUFJLENBQUMsSUFBSSxDQUFDLFVBQVUsSUFBSSxHQUFHLElBQUksSUFBSSxDQUFDLFVBQVUsR0FBRyxHQUFHLENBQUMsRUFBRSxDQUFDO2dCQUNqRSxNQUFNLElBQUksWUFBWSxDQUFDLFlBQVksQ0FBQyxDQUFDO1lBQ3ZDLENBQUM7aUJBQU0sQ0FBQztnQkFDTixNQUFNLElBQUksS0FBSyxDQUFDLFlBQVksQ0FBQyxDQUFDO1lBQ2hDLENBQUM7UUFDSCxDQUFDO1FBRUQsTUFBTSxPQUFPLEdBQUcsSUFBSSxPQUFPLEVBQUUsQ0FBQztRQUM5QixLQUFLLE1BQU0sQ0FBQyxHQUFHLEVBQUUsS0FBSyxDQUFDLElBQUksTUFBTSxDQUFDLE9BQU8sQ0FBQyxJQUFJLENBQUMsT0FBTyxDQUFDLEVBQUUsQ0FBQztZQUN4RCxJQUFJLE9BQU8sS0FBSyxLQUFLLFFBQVEsRUFBRSxDQUFDO2dCQUM5QixPQUFPLENBQUMsTUFBTSxDQUFDLEdBQUcsRUFBRSxLQUFLLENBQUMsQ0FBQztZQUM3QixDQUFDO2lCQUFNLElBQUksS0FBSyxDQUFDLE9BQU8sQ0FBQyxLQUFLLENBQUMsRUFBRSxDQUFDO2dCQUNoQyxLQUFLLE1BQU0sQ0FBQyxJQUFJLEtBQUssRUFBRSxDQUFDO29CQUN0QixPQUFPLENBQUMsTUFBTSxDQUFDLEdBQUcsRUFBRSxDQUFDLENBQUMsQ0FBQztnQkFDekIsQ0FBQztZQUNILENBQUM7UUFDSCxDQUFDO1FBRUQsT0FBTztZQUNMLFFBQVEsRUFBRSxZQUFZO1lBQ3RCLE9BQU87U0FDUixDQUFDO0lBQ0osQ0FBQyxDQUFDO0FBQ0osQ0FBQyJ9