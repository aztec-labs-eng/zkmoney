function unsupportedReactNativeKeysExport(name: string): never {
  throw new Error(
    `@obsidion/react-native-keys test shim does not provide ${name}. ` +
      "Mock it in the test or move the test to a native-backed integration suite.",
  )
}

export const SecureGrumpkinKey = {
  storeGrumpkinKey: () => unsupportedReactNativeKeysExport("SecureGrumpkinKey.storeGrumpkinKey"),
  loadGrumpkinKey: () => unsupportedReactNativeKeysExport("SecureGrumpkinKey.loadGrumpkinKey"),
  grumpkinKeyExists: () => unsupportedReactNativeKeysExport("SecureGrumpkinKey.grumpkinKeyExists"),
  deleteGrumpkinKey: () => unsupportedReactNativeKeysExport("SecureGrumpkinKey.deleteGrumpkinKey"),
}

export const SecureKeys = {
  storeMasterSecret: () => unsupportedReactNativeKeysExport("SecureKeys.storeMasterSecret"),
  loadMasterSecret: () => unsupportedReactNativeKeysExport("SecureKeys.loadMasterSecret"),
  deleteMasterSecret: () => unsupportedReactNativeKeysExport("SecureKeys.deleteMasterSecret"),
}

export const SecureMsk = {
  store: () => unsupportedReactNativeKeysExport("SecureMsk.store"),
  load: () => unsupportedReactNativeKeysExport("SecureMsk.load"),
  delete: () => unsupportedReactNativeKeysExport("SecureMsk.delete"),
}
