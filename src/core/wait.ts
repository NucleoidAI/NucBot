export async function waitFor<T>(
  check: () => Promise<T | undefined>,
  options: { timeoutMs: number; everyMs: number; sleep?: (ms: number) => Promise<unknown>; now?: () => number },
): Promise<T | undefined> {
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const deadline = now() + options.timeoutMs
  for (;;) {
    const found = await check().catch(() => undefined)
    if (found !== undefined) return found
    if (now() >= deadline) return undefined
    await sleep(Math.min(options.everyMs, Math.max(0, deadline - now())))
  }
}
