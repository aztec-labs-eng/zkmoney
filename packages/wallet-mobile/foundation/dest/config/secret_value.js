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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoic2VjcmV0X3ZhbHVlLmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vc3JjL2NvbmZpZy9zZWNyZXRfdmFsdWUudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsT0FBTyxFQUFFLE9BQU8sRUFBRSxNQUFNLE1BQU0sQ0FBQztBQUcvQjs7R0FFRztBQUNILE1BQU0sT0FBTyxXQUFXO0lBTUg7SUFMbkIsMkZBQTJGO0lBQzNGLE1BQU0sQ0FBSTtJQUVWLFlBQ0UsS0FBUSxFQUNTLGdCQUFnQixZQUFZO1FBQTVCLGtCQUFhLEdBQWIsYUFBYSxDQUFlO1FBRTdDLElBQUksQ0FBQyxNQUFNLEdBQUcsS0FBSyxDQUFDO0lBQ3RCLENBQUM7SUFFRDs7T0FFRztJQUNJLFFBQVE7UUFDYixPQUFPLElBQUksQ0FBQyxNQUFNLENBQUM7SUFDckIsQ0FBQztJQUVEOztPQUVHO0lBQ0ksUUFBUTtRQUNiLE9BQU8sSUFBSSxDQUFDLGFBQWEsQ0FBQztJQUM1QixDQUFDO0lBRUQ7O09BRUc7SUFDSSxNQUFNO1FBQ1gsT0FBTyxJQUFJLENBQUMsYUFBYSxDQUFDO0lBQzVCLENBQUM7SUFFTSxDQUFDLE9BQU8sQ0FBQyxNQUFNLENBQUM7UUFDckIsT0FBTyxJQUFJLENBQUMsUUFBUSxFQUFFLENBQUM7SUFDekIsQ0FBQztJQUVEOztPQUVHO0lBQ0gsTUFBTSxDQUFDLE1BQU0sQ0FBSSxXQUFpQztRQUNoRCxPQUFPLFdBQVcsQ0FBQyxTQUFTLENBQUMsS0FBSyxDQUFDLEVBQUUsQ0FBQyxJQUFJLFdBQVcsQ0FBSSxLQUFLLENBQUMsQ0FBQyxDQUFDO0lBQ25FLENBQUM7Q0FDRiJ9