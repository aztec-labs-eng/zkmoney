/**
 * Represents an error thrown when an operation is interrupted unexpectedly.
 * This custom error class extends the built-in Error class in JavaScript and
 * can be used to handle cases where a process or task is terminated before completion.
 */
export class InterruptError extends Error {
    name = 'InterruptError';
}
/**
 * An error thrown when an action times out.
 */
export class TimeoutError extends Error {
    name = 'TimeoutError';
}
/**
 * Represents an error thrown when an operation is aborted.
 */
export class AbortError extends Error {
    name = 'AbortError';
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW5kZXguanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi9zcmMvZXJyb3IvaW5kZXgudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUE7Ozs7R0FJRztBQUNILE1BQU0sT0FBTyxjQUFlLFNBQVEsS0FBSztJQUNkLElBQUksR0FBRyxnQkFBZ0IsQ0FBQztDQUNsRDtBQUVEOztHQUVHO0FBQ0gsTUFBTSxPQUFPLFlBQWEsU0FBUSxLQUFLO0lBQ1osSUFBSSxHQUFHLGNBQWMsQ0FBQztDQUNoRDtBQUVEOztHQUVHO0FBQ0gsTUFBTSxPQUFPLFVBQVcsU0FBUSxLQUFLO0lBQ1YsSUFBSSxHQUFHLFlBQVksQ0FBQztDQUM5QyJ9