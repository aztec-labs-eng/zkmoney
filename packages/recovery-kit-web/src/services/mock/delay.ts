export function delay(ms: number, jitter = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms + (jitter ? Math.random() * jitter : 0)))
}
