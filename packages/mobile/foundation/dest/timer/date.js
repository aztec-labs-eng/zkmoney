import { createLogger } from '../log/simple-logger.js';
/** Returns current datetime. */
export class DateProvider {
    now() {
        return Date.now();
    }
    nowInSeconds() {
        return Math.floor(this.now() / 1000);
    }
}
/** Returns current datetime and allows to override it. */
export class TestDateProvider extends DateProvider {
    logger;
    offset = 0;
    constructor(logger = createLogger('foundation:test-date-provider')) {
        super();
        this.logger = logger;
    }
    now() {
        return Date.now() + this.offset;
    }
    setTime(timeMs) {
        this.offset = timeMs - Date.now();
        this.logger.warn(`Time set to ${new Date(timeMs).toISOString()}`, { offset: this.offset, timeMs });
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiZGF0ZS5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbIi4uLy4uL3NyYy90aW1lci9kYXRlLnRzIl0sIm5hbWVzIjpbXSwibWFwcGluZ3MiOiJBQUFBLE9BQU8sRUFBRSxZQUFZLEVBQUUsTUFBTSx5QkFBeUIsQ0FBQztBQUV2RCxnQ0FBZ0M7QUFDaEMsTUFBTSxPQUFPLFlBQVk7SUFDaEIsR0FBRztRQUNSLE9BQU8sSUFBSSxDQUFDLEdBQUcsRUFBRSxDQUFDO0lBQ3BCLENBQUM7SUFFTSxZQUFZO1FBQ2pCLE9BQU8sSUFBSSxDQUFDLEtBQUssQ0FBQyxJQUFJLENBQUMsR0FBRyxFQUFFLEdBQUcsSUFBSSxDQUFDLENBQUM7SUFDdkMsQ0FBQztDQUNGO0FBRUQsMERBQTBEO0FBQzFELE1BQU0sT0FBTyxnQkFBaUIsU0FBUSxZQUFZO0lBR25CO0lBRnJCLE1BQU0sR0FBRyxDQUFDLENBQUM7SUFFbkIsWUFBNkIsU0FBUyxZQUFZLENBQUMsK0JBQStCLENBQUM7UUFDakYsS0FBSyxFQUFFLENBQUM7UUFEbUIsV0FBTSxHQUFOLE1BQU0sQ0FBZ0Q7SUFFbkYsQ0FBQztJQUVlLEdBQUc7UUFDakIsT0FBTyxJQUFJLENBQUMsR0FBRyxFQUFFLEdBQUcsSUFBSSxDQUFDLE1BQU0sQ0FBQztJQUNsQyxDQUFDO0lBRU0sT0FBTyxDQUFDLE1BQWM7UUFDM0IsSUFBSSxDQUFDLE1BQU0sR0FBRyxNQUFNLEdBQUcsSUFBSSxDQUFDLEdBQUcsRUFBRSxDQUFDO1FBQ2xDLElBQUksQ0FBQyxNQUFNLENBQUMsSUFBSSxDQUFDLGVBQWUsSUFBSSxJQUFJLENBQUMsTUFBTSxDQUFDLENBQUMsV0FBVyxFQUFFLEVBQUUsRUFBRSxFQUFFLE1BQU0sRUFBRSxJQUFJLENBQUMsTUFBTSxFQUFFLE1BQU0sRUFBRSxDQUFDLENBQUM7SUFDckcsQ0FBQztDQUNGIn0=