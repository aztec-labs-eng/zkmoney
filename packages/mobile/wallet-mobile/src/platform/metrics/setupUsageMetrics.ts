import Constants from "expo-constants"
import * as Device from "expo-device"
import {
  AnonymousDeviceIdProvider,
  UsageMetricsService,
  setUsageMetricsService,
  type IStorageAdapter,
  type IUsageMetricsService,
  type MetricsEnvironment,
} from "@obsidion/front-core"

import { NETWORK, USAGE_METRICS_URL } from "@/config"
import { KeychainMetricsDeviceIdStore } from "./KeychainMetricsDeviceIdStore"

/**
 * Build the app-wide opt-in usage metrics service and register it on the
 * front-core accessor. Collection stays off until the Settings toggle is
 * enabled; with no endpoint (sandbox, dev builds without the env override)
 * the service still manages the toggle/id but never delivers.
 */
export function setupUsageMetrics(storage: IStorageAdapter): IUsageMetricsService {
  const osMajor = (Device.osVersion ?? "").split(".")[0] ?? ""
  const service = new UsageMetricsService(
    {
      endpointUrl: USAGE_METRICS_URL,
      environment: NETWORK as MetricsEnvironment,
      platform: "ios",
      osMajorVersion: /^\d{1,3}$/.test(osMajor) ? osMajor : "",
      appVersion: Constants.expoConfig?.version ?? "",
      appBuild: Constants.expoConfig?.ios?.buildNumber ?? "",
    },
    {
      storage,
      deviceId: new AnonymousDeviceIdProvider(new KeychainMetricsDeviceIdStore()),
    },
  )
  setUsageMetricsService(service)
  return service
}
