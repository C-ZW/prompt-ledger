/** One prompt the person typed. `summary` is set once a compaction had to shorten it. */
export type Entry = { at: number; text: string; summary?: string; id?: string }

declare module 'claude-code' {
  interface PluginState {
    'prompt-ledger': {
      entries: Shaped<Entry[]>
      isInjected: boolean
      mark: string
      evicted: number
      anchors: string[]
    }
  }
}
