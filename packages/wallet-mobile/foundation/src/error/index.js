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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW5kZXguanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJpbmRleC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQTs7OztHQUlHO0FBQ0gsTUFBTSxPQUFPLGNBQWUsU0FBUSxLQUFLO0lBQ2QsSUFBSSxHQUFHLGdCQUFnQixDQUFDO0NBQ2xEO0FBRUQ7O0dBRUc7QUFDSCxNQUFNLE9BQU8sWUFBYSxTQUFRLEtBQUs7SUFDWixJQUFJLEdBQUcsY0FBYyxDQUFDO0NBQ2hEO0FBRUQ7O0dBRUc7QUFDSCxNQUFNLE9BQU8sVUFBVyxTQUFRLEtBQUs7SUFDVixJQUFJLEdBQUcsWUFBWSxDQUFDO0NBQzlDIn0=