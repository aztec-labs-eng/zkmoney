/**
 * Check an array size, and cast it to a tuple.
 * @param array - The array.
 * @param n - The size.
 * @returns The case tuple, or throws Error.
 */
export function assertLength(array, n) {
    if (array.length !== n) {
        throw new Error(`Wrong 'fixed array' size. Expected ${n}, got ${array.length}.`);
    }
    return array;
}
/**
 * Annoyingly, mapping a tuple does not preserve length.
 * This is a helper to preserve length during a map operation.
 * @see https://github.com/microsoft/TypeScript/issues/29841.
 * @param array - A tuple array.
 */
export function mapTuple(tuple, fn) {
    return tuple.map(fn);
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoidHlwZXMuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJ0eXBlcy50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFVQTs7Ozs7R0FLRztBQUNILE1BQU0sVUFBVSxZQUFZLENBQXNCLEtBQVUsRUFBRSxDQUFJO0lBQ2hFLElBQUksS0FBSyxDQUFDLE1BQU0sS0FBSyxDQUFDLEVBQUUsQ0FBQztRQUN2QixNQUFNLElBQUksS0FBSyxDQUFDLHNDQUFzQyxDQUFDLFNBQVMsS0FBSyxDQUFDLE1BQU0sR0FBRyxDQUFDLENBQUM7SUFDbkYsQ0FBQztJQUNELE9BQU8sS0FBb0IsQ0FBQztBQUM5QixDQUFDO0FBVUQ7Ozs7O0dBS0c7QUFDSCxNQUFNLFVBQVUsUUFBUSxDQUFzRCxLQUFRLEVBQUUsRUFBSztJQUMzRixPQUFPLEtBQUssQ0FBQyxHQUFHLENBQUMsRUFBRSxDQUFtQixDQUFDO0FBQ3pDLENBQUMifQ==