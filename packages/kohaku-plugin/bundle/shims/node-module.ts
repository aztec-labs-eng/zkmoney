/** Browser stand-in for `node:module`, which `@aztec-labs/ethereum`'s deploy module reaches at import. */
export function createRequire(): (id: string) => never {
  return (id) => {
    throw new Error(`require("${id}") is not available in the browser`)
  }
}
