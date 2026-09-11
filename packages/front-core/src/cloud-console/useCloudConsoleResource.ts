import { useEffect, useState } from "react"

export type CloudConsoleResource<T> =
  | { status: "loading"; data?: undefined; error?: undefined }
  | { status: "ready"; data: T; error?: undefined }
  | { status: "error"; data?: undefined; error: unknown }

export function useCloudConsoleResource<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
): CloudConsoleResource<T> {
  const [result, setResult] = useState<{ key: string; value: CloudConsoleResource<T> }>()
  useEffect(() => {
    if (key === null) return
    const controller = new AbortController()
    let active = true
    setResult({ key, value: { status: "loading" } })
    load(controller.signal).then(
      (data) => {
        if (active) setResult({ key, value: { status: "ready", data } })
      },
      (error) => {
        if (active) setResult({ key, value: { status: "error", error } })
      },
    )
    return () => {
      active = false
      controller.abort()
    }
  }, [key, load])
  return key !== null && result?.key === key ? result.value : { status: "loading" }
}
