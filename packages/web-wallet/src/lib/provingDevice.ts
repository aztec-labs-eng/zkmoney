export function provingDevice(): { cross_origin_isolated: boolean; hardware_concurrency?: number } {
  return {
    cross_origin_isolated: globalThis.crossOriginIsolated === true,
    hardware_concurrency: globalThis.navigator?.hardwareConcurrency || undefined,
  }
}
