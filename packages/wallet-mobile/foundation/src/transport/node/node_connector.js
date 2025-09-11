import { NodeConnectorSocket } from './node_connector_socket.js';
/**
 * The NodeConnector class is a concrete implementation of the Connector interface, utilizing worker_threads for
 * efficient parallel execution. This class provides an easy way to establish a connection with a Worker instance,
 * allowing seamless communication via sockets.
 *
 * @example
 * const worker = new Worker('./path/to/worker.js');
 * const nodeConnector = new NodeConnector(worker);
 * const socket = await nodeConnector.createSocket();
 * socket.send('Hello from main thread!');
 */
export class NodeConnector {
    worker;
    constructor(worker) {
        this.worker = worker;
    }
    /**
     * Creates a new instance of NodeConnectorSocket using the worker provided in the constructor.
     * The createSocket method is used to establish connections using the worker_threads module,
     * allowing for efficient and fast communication between different parts of the application.
     *
     * @returns A Promise that resolves to a newly created NodeConnectorSocket instance.
     */
    createSocket() {
        return Promise.resolve(new NodeConnectorSocket(this.worker));
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoibm9kZV9jb25uZWN0b3IuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJub2RlX2Nvbm5lY3Rvci50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFHQSxPQUFPLEVBQUUsbUJBQW1CLEVBQUUsTUFBTSw0QkFBNEIsQ0FBQztBQUVqRTs7Ozs7Ozs7OztHQVVHO0FBQ0gsTUFBTSxPQUFPLGFBQWE7SUFDSjtJQUFwQixZQUFvQixNQUFjO1FBQWQsV0FBTSxHQUFOLE1BQU0sQ0FBUTtJQUFHLENBQUM7SUFFdEM7Ozs7OztPQU1HO0lBQ0gsWUFBWTtRQUNWLE9BQU8sT0FBTyxDQUFDLE9BQU8sQ0FBQyxJQUFJLG1CQUFtQixDQUFDLElBQUksQ0FBQyxNQUFNLENBQUMsQ0FBQyxDQUFDO0lBQy9ELENBQUM7Q0FDRiJ9