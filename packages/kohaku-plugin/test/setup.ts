/** The plugin reaches the network only through the host: any global fetch fails the test. */
globalThis.fetch = ((input: RequestInfo | URL) => {
  throw new Error(`global fetch called for ${String(input)}`)
}) as typeof fetch
