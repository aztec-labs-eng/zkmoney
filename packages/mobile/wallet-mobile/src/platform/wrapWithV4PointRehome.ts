/**
 * Re-home caller-supplied Points into v4-realm instances on every method call.
 *
 * Link/hook decoding runs in front-core (v5 classes). Fr is value-compatible
 * across realms but Point is not — the v5 fork's toFields() omits isInfinite,
 * so a foreign point inside v4 PublicKeys misaligns the address hash. The write
 * validates self-consistently in memory, then the store round-trip rebuilds
 * native points and every subsequent read fails ("Address cannot be derived
 * from public keys and partial address").
 */

// any ctors — v4 Fr/Point aren't imported here so v5 boots never evaluate the
// frozen sdk-mobile-v4 tree just by loading this module; their construct
// signatures also aren't stable across the dual install.
/* eslint-disable @typescript-eslint/no-explicit-any */
type FieldCtor = new (value: any) => any
type PointCtor = new (x: any, y: any, isInfinite?: boolean) => any
/* eslint-enable @typescript-eslint/no-explicit-any */

function isFrLike(v: unknown): v is { toBigInt: () => bigint } {
  return typeof (v as { toBigInt?: unknown })?.toBigInt === "function"
}

function isPointLike(
  v: unknown,
): v is { x: { toBigInt: () => bigint }; y: { toBigInt: () => bigint }; isInfinite?: boolean } {
  return isFrLike((v as { x?: unknown })?.x) && isFrLike((v as { y?: unknown })?.y)
}

function rehomePoints(v: unknown, Fr: FieldCtor, Point: PointCtor): unknown {
  if (isPointLike(v)) {
    return new Point(new Fr(v.x.toBigInt()), new Fr(v.y.toBigInt()), Boolean(v.isInfinite))
  }
  if (Array.isArray(v)) return v.map((x) => rehomePoints(x, Fr, Point))
  if (v && (v as object).constructor === Object) {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, rehomePoints(x, Fr, Point)]),
    )
  }
  return v
}

/** Proxy that converts foreign Points in args to the given v4 Fr/Point classes. */
export function wrapWithV4PointRehome<T extends object>(
  service: T,
  Fr: FieldCtor,
  Point: PointCtor,
): T {
  return new Proxy(service, {
    get(target, prop, receiver) {
      const val = Reflect.get(target, prop, receiver)
      if (typeof val !== "function") return val
      return (...args: unknown[]) => val.apply(target, args.map((a) => rehomePoints(a, Fr, Point)))
    },
  })
}
