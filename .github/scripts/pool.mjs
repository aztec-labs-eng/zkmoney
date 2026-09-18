export async function pool(items, run, limit = 16) {
  const list = [...items]
  const results = new Array(list.length)
  let next = 0
  let failure
  await Promise.all(
    Array.from({ length: Math.min(limit, list.length) }, async () => {
      while (next < list.length && failure === undefined) {
        const index = next++
        try {
          results[index] = await run(list[index])
        } catch (error) {
          failure ??= error
        }
      }
    }),
  )
  if (failure !== undefined) throw failure
  return results
}
