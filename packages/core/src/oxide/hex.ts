/** Whether two hex strings, such as addresses, are the same whatever the case of their letters. */
export const sameHex = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
