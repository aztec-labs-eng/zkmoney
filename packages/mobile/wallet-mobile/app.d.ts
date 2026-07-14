/// <reference types="nativewind/types" />

// Image/asset module declarations — tsc can't resolve these but Metro handles them
declare module "*.png" {
  const value: number
  export default value
}
declare module "*.jpg" {
  const value: number
  export default value
}
declare module "*.svg" {
  const value: number
  export default value
}

declare module "expo-modules-core" {
  export function requireNativeViewManager<T = any>(name: string): React.ComponentType<T>
}
