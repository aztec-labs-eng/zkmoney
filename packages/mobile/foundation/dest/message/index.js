export class MessageHeader {
    /** An number to identify this message */
    messageId;
    /** If this message is a response to a request, the messageId of the request */
    requestId;
    constructor({ messageId, requestId }) {
        this.messageId = messageId ?? 0;
        this.requestId = requestId ?? 0;
    }
    static fromMessagePack(data) {
        return new MessageHeader(data);
    }
}
export class TypedMessage {
    msgType;
    header;
    value;
    constructor(msgType, header, value) {
        this.msgType = msgType;
        this.header = header;
        this.value = value;
    }
    static fromMessagePack(data) {
        return new TypedMessage(data['msgType'], MessageHeader.fromMessagePack(data['header']), data['value']);
    }
    static isTypedMessageLike(obj) {
        return typeof obj === 'object' && obj !== null && 'msgType' in obj && 'header' in obj && 'value' in obj;
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW5kZXguanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi9zcmMvbWVzc2FnZS9pbmRleC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFPQSxNQUFNLE9BQU8sYUFBYTtJQUN4Qix5Q0FBeUM7SUFDekIsU0FBUyxDQUFTO0lBQ2xDLCtFQUErRTtJQUMvRCxTQUFTLENBQVM7SUFFbEMsWUFBWSxFQUFFLFNBQVMsRUFBRSxTQUFTLEVBQXFCO1FBQ3JELElBQUksQ0FBQyxTQUFTLEdBQUcsU0FBUyxJQUFJLENBQUMsQ0FBQztRQUNoQyxJQUFJLENBQUMsU0FBUyxHQUFHLFNBQVMsSUFBSSxDQUFDLENBQUM7SUFDbEMsQ0FBQztJQUVELE1BQU0sQ0FBQyxlQUFlLENBQUMsSUFBWTtRQUNqQyxPQUFPLElBQUksYUFBYSxDQUFDLElBQXlCLENBQUMsQ0FBQztJQUN0RCxDQUFDO0NBQ0Y7QUFXRCxNQUFNLE9BQU8sWUFBWTtJQUVMO0lBQ0E7SUFDQTtJQUhsQixZQUNrQixPQUFVLEVBQ1YsTUFBcUIsRUFDckIsS0FBUTtRQUZSLFlBQU8sR0FBUCxPQUFPLENBQUc7UUFDVixXQUFNLEdBQU4sTUFBTSxDQUFlO1FBQ3JCLFVBQUssR0FBTCxLQUFLLENBQUc7SUFDdkIsQ0FBQztJQUVKLE1BQU0sQ0FBQyxlQUFlLENBQU8sSUFBc0I7UUFDakQsT0FBTyxJQUFJLFlBQVksQ0FBTyxJQUFJLENBQUMsU0FBUyxDQUFNLEVBQUUsYUFBYSxDQUFDLGVBQWUsQ0FBQyxJQUFJLENBQUMsUUFBUSxDQUFDLENBQUMsRUFBRSxJQUFJLENBQUMsT0FBTyxDQUFDLENBQUMsQ0FBQztJQUNwSCxDQUFDO0lBRUQsTUFBTSxDQUFDLGtCQUFrQixDQUFDLEdBQVE7UUFDaEMsT0FBTyxPQUFPLEdBQUcsS0FBSyxRQUFRLElBQUksR0FBRyxLQUFLLElBQUksSUFBSSxTQUFTLElBQUksR0FBRyxJQUFJLFFBQVEsSUFBSSxHQUFHLElBQUksT0FBTyxJQUFJLEdBQUcsQ0FBQztJQUMxRyxDQUFDO0NBQ0YifQ==