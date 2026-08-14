import { LocalConfigStore } from "@obsidion/front-core"
import { SqliteStorageAdapter } from "../adapters/SqliteStorageAdapter"

/**
 * The app's one LocalConfigStore. Module scope so non-React code (resetApp) can
 * reach it; _layout.tsx awaits init() during boot and mounts ConfigProvider
 * with this instance.
 */
export const configService = new LocalConfigStore(new SqliteStorageAdapter())
