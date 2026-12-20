/**
 * App-wide registry of "save what you are editing now" callbacks, so actions
 * outside an editor (sending an agent message) see the latest values.
 * `PendingSavesProvider` registers its `flushAll` while mounted.
 */
type FlushFn = () => Promise<void> | void

const fns = new Set<FlushFn>()

export function registerFlush(fn: FlushFn): () => void {
  fns.add(fn)
  return () => {
    fns.delete(fn)
  }
}

/** Runs every registered flush; never throws. */
export async function flushAll(): Promise<void> {
  await Promise.allSettled([...fns].map((fn) => Promise.resolve().then(fn)))
}
