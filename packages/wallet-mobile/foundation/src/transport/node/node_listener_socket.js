/**
 * An implementation of a TransportSocket using MessagePorts.
 */
export class NodeListenerSocket {
    port;
    constructor(port) {
        this.port = port;
    }
    /**
     * Sends a message through the MessagePort along with any provided Transferables.
     * The transfer list allows for efficient sending of certain types of data,
     * such as ArrayBuffer, ImageBitmap, and MessagePort.
     * The Promise resolves once the message has been successfully sent.
     *
     * @param msg - The message to be sent through the MessagePort.
     * @param transfer - An optional array of Transferable objects to be transferred.
     * @returns A Promise that resolves once the message has been sent.
     */
    send(msg, transfer = []) {
        this.port.postMessage(msg, transfer);
        return Promise.resolve();
    }
    /**
     * Registers a callback function to handle incoming messages from the MessagePort.
     * When a message is received, the provided callback function will be invoked with
     * the received message as its argument. This method allows for efficient and
     * dynamic handling of incoming data in a NodeListenerSocket instance.
     *
     * @param cb - The callback function to process incoming messages.
     */
    registerHandler(cb) {
        this.port.on('message', cb);
    }
    /**
     * Closes the NodeListenerSocket instance, removing all listeners and closing the underlying MessagePort.
     * Sends an undefined message to notify any connected ports about the closure before removing event listeners
     * and cleaning up resources. This method should be called when the socket is no longer needed to avoid memory leaks.
     */
    close() {
        void this.send(undefined);
        this.port.removeAllListeners();
        this.port.close();
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoibm9kZV9saXN0ZW5lcl9zb2NrZXQuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJub2RlX2xpc3RlbmVyX3NvY2tldC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFJQTs7R0FFRztBQUNILE1BQU0sT0FBTyxrQkFBa0I7SUFDVDtJQUFwQixZQUFvQixJQUFpQjtRQUFqQixTQUFJLEdBQUosSUFBSSxDQUFhO0lBQUcsQ0FBQztJQUV6Qzs7Ozs7Ozs7O09BU0c7SUFDSCxJQUFJLENBQUMsR0FBUSxFQUFFLFdBQTJCLEVBQUU7UUFDMUMsSUFBSSxDQUFDLElBQUksQ0FBQyxXQUFXLENBQUMsR0FBRyxFQUFFLFFBQThCLENBQUMsQ0FBQztRQUMzRCxPQUFPLE9BQU8sQ0FBQyxPQUFPLEVBQUUsQ0FBQztJQUMzQixDQUFDO0lBRUQ7Ozs7Ozs7T0FPRztJQUNILGVBQWUsQ0FBQyxFQUFxQjtRQUNuQyxJQUFJLENBQUMsSUFBSSxDQUFDLEVBQUUsQ0FBQyxTQUFTLEVBQUUsRUFBRSxDQUFDLENBQUM7SUFDOUIsQ0FBQztJQUVEOzs7O09BSUc7SUFDSCxLQUFLO1FBQ0gsS0FBSyxJQUFJLENBQUMsSUFBSSxDQUFDLFNBQVMsQ0FBQyxDQUFDO1FBQzFCLElBQUksQ0FBQyxJQUFJLENBQUMsa0JBQWtCLEVBQUUsQ0FBQztRQUMvQixJQUFJLENBQUMsSUFBSSxDQUFDLEtBQUssRUFBRSxDQUFDO0lBQ3BCLENBQUM7Q0FDRiJ9