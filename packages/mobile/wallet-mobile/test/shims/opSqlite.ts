export function open(_options: { name: string }): never {
  throw new Error(
    "@op-engineering/op-sqlite test shim does not open databases. " +
      "Mock it in the test or move the test to a native-backed integration suite.",
  )
}
