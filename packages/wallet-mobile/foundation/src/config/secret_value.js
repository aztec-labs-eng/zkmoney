import { inspect } from 'util';
/**
 * A class wrapping a secret value to protect it from accidently being leaked in logs
 */
export class SecretValue {
    redactedValue;
    /** The secret value. Use a private member field so that it's not visible to the outside */
    #value;
    constructor(value, redactedValue = '[Redacted]') {
        this.redactedValue = redactedValue;
        this.#value = value;
    }
    /**
     * Returns the wrapped value
     */
    getValue() {
        return this.#value;
    }
    /**
     * Returns a redacted string representation of the value
     */
    toString() {
        return this.redactedValue;
    }
    /**
     * Returns a redacted string representation of the value
     */
    toJSON() {
        return this.redactedValue;
    }
    [inspect.custom]() {
        return this.toString();
    }
    /**
     * Returns a Zod schema
     */
    static schema(valueSchema) {
        return valueSchema.transform(value => new SecretValue(value));
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoic2VjcmV0X3ZhbHVlLmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsic2VjcmV0X3ZhbHVlLnRzIl0sIm5hbWVzIjpbXSwibWFwcGluZ3MiOiJBQUFBLE9BQU8sRUFBRSxPQUFPLEVBQUUsTUFBTSxNQUFNLENBQUM7QUFHL0I7O0dBRUc7QUFDSCxNQUFNLE9BQU8sV0FBVztJQU1IO0lBTG5CLDJGQUEyRjtJQUMzRixNQUFNLENBQUk7SUFFVixZQUNFLEtBQVEsRUFDUyxnQkFBZ0IsWUFBWTtRQUE1QixrQkFBYSxHQUFiLGFBQWEsQ0FBZTtRQUU3QyxJQUFJLENBQUMsTUFBTSxHQUFHLEtBQUssQ0FBQztJQUN0QixDQUFDO0lBRUQ7O09BRUc7SUFDSSxRQUFRO1FBQ2IsT0FBTyxJQUFJLENBQUMsTUFBTSxDQUFDO0lBQ3JCLENBQUM7SUFFRDs7T0FFRztJQUNJLFFBQVE7UUFDYixPQUFPLElBQUksQ0FBQyxhQUFhLENBQUM7SUFDNUIsQ0FBQztJQUVEOztPQUVHO0lBQ0ksTUFBTTtRQUNYLE9BQU8sSUFBSSxDQUFDLGFBQWEsQ0FBQztJQUM1QixDQUFDO0lBRU0sQ0FBQyxPQUFPLENBQUMsTUFBTSxDQUFDO1FBQ3JCLE9BQU8sSUFBSSxDQUFDLFFBQVEsRUFBRSxDQUFDO0lBQ3pCLENBQUM7SUFFRDs7T0FFRztJQUNILE1BQU0sQ0FBQyxNQUFNLENBQUksV0FBaUM7UUFDaEQsT0FBTyxXQUFXLENBQUMsU0FBUyxDQUFDLEtBQUssQ0FBQyxFQUFFLENBQUMsSUFBSSxXQUFXLENBQUksS0FBSyxDQUFDLENBQUMsQ0FBQztJQUNuRSxDQUFDO0NBQ0YifQ==