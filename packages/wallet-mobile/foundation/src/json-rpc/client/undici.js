import { Agent } from 'undici';
import { createLogger } from '../../log/pino-logger.js';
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoidW5kaWNpLmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsidW5kaWNpLnRzIl0sIm5hbWVzIjpbXSwibWFwcGluZ3MiOiJBQUFBLE9BQU8sRUFBRSxLQUFLLEVBQW1CLE1BQU0sUUFBUSxDQUFDO0FBRWhELE9BQU8sRUFBRSxZQUFZLEVBQUUsTUFBTSwwQkFBMEIsQ0FBQztBQUN4RCxPQUFPLEVBQUUsWUFBWSxFQUFFLE1BQU0sc0JBQXNCLENBQUM7QUFDcEQsT0FBTyxFQUFFLGFBQWEsRUFBRSxNQUFNLGVBQWUsQ0FBQztBQUc5QyxNQUFNLEdBQUcsR0FBRyxZQUFZLENBQUMsaUNBQWlDLENBQUMsQ0FBQztBQUU1RCxPQUFPLEVBQUUsS0FBSyxFQUFFLENBQUM7QUFFakIsTUFBTSxVQUFVLGVBQWUsQ0FBQyxNQUFNLEdBQUcsSUFBSSxLQUFLLEVBQUU7SUFDbEQsT0FBTyxLQUFLLEVBQUUsSUFBWSxFQUFFLElBQWEsRUFBRSxlQUF1QyxFQUFFLEVBQUUsT0FBTyxHQUFHLEtBQUssRUFBRSxFQUFFO1FBQ3ZHLEdBQUcsQ0FBQyxLQUFLLENBQUMsd0JBQXdCLElBQUksRUFBRSxFQUFFLEVBQUUsSUFBSSxFQUFFLElBQUksRUFBRSxDQUFDLENBQUM7UUFDMUQsSUFBSSxJQUE2QixDQUFDO1FBQ2xDLElBQUksQ0FBQztZQUNILElBQUksR0FBRyxNQUFNLE1BQU0sQ0FBQyxPQUFPLENBQUM7Z0JBQzFCLE1BQU0sRUFBRSxNQUFNO2dCQUNkLE1BQU0sRUFBRSxJQUFJLEdBQUcsQ0FBQyxJQUFJLENBQUM7Z0JBQ3JCLElBQUksRUFBRSxHQUFHO2dCQUNULElBQUksRUFBRSxhQUFhLENBQUMsSUFBSSxDQUFDO2dCQUN6QixPQUFPLEVBQUU7b0JBQ1AsR0FBRyxZQUFZO29CQUNmLGNBQWMsRUFBRSxrQkFBa0I7aUJBQ25DO2FBQ0YsQ0FBQyxDQUFDO1FBQ0wsQ0FBQztRQUFDLE9BQU8sR0FBRyxFQUFFLENBQUM7WUFDYixNQUFNLFlBQVksR0FBRyw0QkFBNEIsSUFBSSxLQUFLLE1BQU0sQ0FBQyxHQUFHLENBQUMsRUFBRSxDQUFDO1lBQ3hFLE1BQU0sSUFBSSxLQUFLLENBQUMsWUFBWSxDQUFDLENBQUM7UUFDaEMsQ0FBQztRQUVELElBQUksWUFBaUIsQ0FBQztRQUN0QixNQUFNLFVBQVUsR0FBRyxJQUFJLENBQUMsVUFBVSxJQUFJLEdBQUcsSUFBSSxJQUFJLENBQUMsVUFBVSxJQUFJLEdBQUcsQ0FBQztRQUNwRSxJQUFJLENBQUM7WUFDSCxZQUFZLEdBQUcsTUFBTSxJQUFJLENBQUMsSUFBSSxDQUFDLElBQUksRUFBRSxDQUFDO1FBQ3hDLENBQUM7UUFBQyxNQUFNLENBQUM7WUFDUCxJQUFJLENBQUMsVUFBVSxFQUFFLENBQUM7Z0JBQ2hCLE1BQU0sSUFBSSxLQUFLLENBQUMsT0FBTyxHQUFHLElBQUksQ0FBQyxVQUFVLENBQUMsQ0FBQztZQUM3QyxDQUFDO1lBQ0QsTUFBTSxJQUFJLEtBQUssQ0FBQyxpQ0FBaUMsTUFBTSxJQUFJLENBQUMsSUFBSSxDQUFDLElBQUksRUFBRSxFQUFFLENBQUMsQ0FBQztRQUM3RSxDQUFDO1FBRUQsSUFBSSxDQUFDLFVBQVUsRUFBRSxDQUFDO1lBQ2hCLE1BQU0sWUFBWSxHQUFHLFNBQVMsSUFBSSxDQUFDLFVBQVUseUJBQXlCLElBQUksS0FBSyxZQUFZLEVBQUUsQ0FBQztZQUM5RixJQUFJLE9BQU8sSUFBSSxDQUFDLElBQUksQ0FBQyxVQUFVLElBQUksR0FBRyxJQUFJLElBQUksQ0FBQyxVQUFVLEdBQUcsR0FBRyxDQUFDLEVBQUUsQ0FBQztnQkFDakUsTUFBTSxJQUFJLFlBQVksQ0FBQyxZQUFZLENBQUMsQ0FBQztZQUN2QyxDQUFDO2lCQUFNLENBQUM7Z0JBQ04sTUFBTSxJQUFJLEtBQUssQ0FBQyxZQUFZLENBQUMsQ0FBQztZQUNoQyxDQUFDO1FBQ0gsQ0FBQztRQUVELE1BQU0sT0FBTyxHQUFHLElBQUksT0FBTyxFQUFFLENBQUM7UUFDOUIsS0FBSyxNQUFNLENBQUMsR0FBRyxFQUFFLEtBQUssQ0FBQyxJQUFJLE1BQU0sQ0FBQyxPQUFPLENBQUMsSUFBSSxDQUFDLE9BQU8sQ0FBQyxFQUFFLENBQUM7WUFDeEQsSUFBSSxPQUFPLEtBQUssS0FBSyxRQUFRLEVBQUUsQ0FBQztnQkFDOUIsT0FBTyxDQUFDLE1BQU0sQ0FBQyxHQUFHLEVBQUUsS0FBSyxDQUFDLENBQUM7WUFDN0IsQ0FBQztpQkFBTSxJQUFJLEtBQUssQ0FBQyxPQUFPLENBQUMsS0FBSyxDQUFDLEVBQUUsQ0FBQztnQkFDaEMsS0FBSyxNQUFNLENBQUMsSUFBSSxLQUFLLEVBQUUsQ0FBQztvQkFDdEIsT0FBTyxDQUFDLE1BQU0sQ0FBQyxHQUFHLEVBQUUsQ0FBQyxDQUFDLENBQUM7Z0JBQ3pCLENBQUM7WUFDSCxDQUFDO1FBQ0gsQ0FBQztRQUVELE9BQU87WUFDTCxRQUFRLEVBQUUsWUFBWTtZQUN0QixPQUFPO1NBQ1IsQ0FBQztJQUNKLENBQUMsQ0FBQztBQUNKLENBQUMifQ==