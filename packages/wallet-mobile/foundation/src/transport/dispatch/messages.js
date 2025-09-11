/**
 * Determines if the given 'msg' is an EventMessage by checking if its 'msgId' property is undefined.
 * Returns true if the input message is of type EventMessage, otherwise false. This utility function can be used
 * to differentiate between instances of ResponseMessage and EventMessage that share a common Payload type.
 *
 * @param msg - The message object that can be either a ResponseMessage or EventMessage with a specific payload.
 * @returns A boolean value indicating whether the input message is an EventMessage (true) or not (false).
 */
export function isEventMessage(msg) {
    return msg.msgId === undefined;
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoibWVzc2FnZXMuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJtZXNzYWdlcy50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUE2Q0E7Ozs7Ozs7R0FPRztBQUNILE1BQU0sVUFBVSxjQUFjLENBQzVCLEdBQXFEO0lBRXJELE9BQVEsR0FBZ0MsQ0FBQyxLQUFLLEtBQUssU0FBUyxDQUFDO0FBQy9ELENBQUMifQ==