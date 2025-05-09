import { NetworkStorage } from "src/backend"

export const nukePXE = async () => {
  // await 3 seconds
  await new Promise((resolve) => setTimeout(resolve, 3000))

  let network = NetworkStorage.getNetworkSync()

  try {
    // 1. Clear PXE data from IndexedDB
    indexedDB.deleteDatabase(`${network.name}/pxe_data`)

    // 2. Clear PXE data from local storage
    network.isInitialized = false
    console.log("network.isInitialized", network.isInitialized)
    await NetworkStorage.updateNetwork(network.name, network)
    console.log("network.isInitialized", network.isInitialized)

    console.log(`Successfully nuked PXE data for ${network.name}`)
    return true
  } catch (error: any) {
    if (error.code === "ENOENT") {
      console.log(`No PXE data found for ${network.name}`)
      return false
    }
    console.error(`Error nuking PXE data for ${network.name}:`, error)
    throw error
  }
}
