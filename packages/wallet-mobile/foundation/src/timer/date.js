import { createLogger } from '../log/pino-logger.js';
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiZGF0ZS5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbImRhdGUudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsT0FBTyxFQUFFLFlBQVksRUFBRSxNQUFNLHVCQUF1QixDQUFDO0FBRXJELGdDQUFnQztBQUNoQyxNQUFNLE9BQU8sWUFBWTtJQUNoQixHQUFHO1FBQ1IsT0FBTyxJQUFJLENBQUMsR0FBRyxFQUFFLENBQUM7SUFDcEIsQ0FBQztJQUVNLFlBQVk7UUFDakIsT0FBTyxJQUFJLENBQUMsS0FBSyxDQUFDLElBQUksQ0FBQyxHQUFHLEVBQUUsR0FBRyxJQUFJLENBQUMsQ0FBQztJQUN2QyxDQUFDO0NBQ0Y7QUFFRCwwREFBMEQ7QUFDMUQsTUFBTSxPQUFPLGdCQUFpQixTQUFRLFlBQVk7SUFHbkI7SUFGckIsTUFBTSxHQUFHLENBQUMsQ0FBQztJQUVuQixZQUE2QixTQUFTLFlBQVksQ0FBQywrQkFBK0IsQ0FBQztRQUNqRixLQUFLLEVBQUUsQ0FBQztRQURtQixXQUFNLEdBQU4sTUFBTSxDQUFnRDtJQUVuRixDQUFDO0lBRWUsR0FBRztRQUNqQixPQUFPLElBQUksQ0FBQyxHQUFHLEVBQUUsR0FBRyxJQUFJLENBQUMsTUFBTSxDQUFDO0lBQ2xDLENBQUM7SUFFTSxPQUFPLENBQUMsTUFBYztRQUMzQixJQUFJLENBQUMsTUFBTSxHQUFHLE1BQU0sR0FBRyxJQUFJLENBQUMsR0FBRyxFQUFFLENBQUM7UUFDbEMsSUFBSSxDQUFDLE1BQU0sQ0FBQyxJQUFJLENBQUMsZUFBZSxJQUFJLElBQUksQ0FBQyxNQUFNLENBQUMsQ0FBQyxXQUFXLEVBQUUsRUFBRSxFQUFFLEVBQUUsTUFBTSxFQUFFLElBQUksQ0FBQyxNQUFNLEVBQUUsTUFBTSxFQUFFLENBQUMsQ0FBQztJQUNyRyxDQUFDO0NBQ0YifQ==