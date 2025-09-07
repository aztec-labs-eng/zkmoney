import { NetworkStorage } from "@obsidion/front-core"

function deleteIndexedDB(dbName: string): Promise<void> {
  try {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(dbName)

      request.onsuccess = () => resolve()
      request.onerror = (event) => reject(event)
      request.onblocked = () => {
        console.warn("Deletion blocked; close other tabs.")
        reject(new Error("Deletion blocked; close other tabs."))
      }
    })
  } catch (error) {
    console.error(`Error deleting IndexedDB database: ${dbName}`, error)
    throw error
  }
}

export const nukePXE = async () => {
  const network = await NetworkStorage.get().getNetworkSync()

  try {
    // 1. Clear PXE data from IndexedDB
    await deleteIndexedDB(`${network.name}/pxe_data`)

    // 2. Clear PXE data from local storage
    network.isInitialized = false
    await NetworkStorage.get().updateNetwork(network.name, network)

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

export const nukeAllPXE = async (): Promise<boolean> => {
  try {
    // Get all database names
    const databases = await indexedDB.databases()

    if (!databases || databases.length === 0) {
      console.log("No IndexedDB databases found to clear")
      return true
    }

    // Delete all databases
    const deletePromises = databases.map((db) => {
      if (db.name) {
        console.log(`Deleting IndexedDB database: ${db.name}`)
        return new Promise<void>((resolve, reject) => {
          const deleteRequest = indexedDB.deleteDatabase(db.name!)
          deleteRequest.onsuccess = () => {
            console.log(`Successfully deleted database: ${db.name}`)
            resolve()
          }
          deleteRequest.onerror = () => {
            console.error(`Failed to delete database: ${db.name}`, deleteRequest.error)
            reject(deleteRequest.error)
          }
          deleteRequest.onblocked = () => {
            console.warn(`Database deletion blocked: ${db.name}`)
            // Resolve anyway as the database will be deleted when connections close
            resolve()
          }
        })
      }
      return Promise.resolve()
    })

    await Promise.all(deletePromises)
    console.log("Successfully cleared all IndexedDB databases")
    return true
  } catch (error) {
    console.error("Error clearing IndexedDB:", error)
    throw error
  }
}
