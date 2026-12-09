// Pure helpers for the admin review editor. No database access, so the page
// can group rows and the server can plan codes with the same rules.

export interface ChainRow {
  id: number
  code: string
  type: string
}

/**
 * Split rows into code chains: rows of one type whose codes are connected by a
 * prefix relation (hyf, hyfi, hyfio). Only rows inside one chain compete for
 * the same candidate slots, so dragging is limited to a chain.
 */
export function groupCodeChains<T extends ChainRow>(rows: readonly T[]): T[][] {
  const sorted = [...rows].sort((a, b) => a.type.localeCompare(b.type) || a.code.localeCompare(b.code) || a.id - b.id)
  const parent = sorted.map((_, index) => index)
  const root = (index: number): number => parent[index] === index ? index : (parent[index] = root(parent[index]))
  // ponytail: O(n²) prefix scan, fine for review batches (≤ a few hundred rows).
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const [a, b] = [sorted[i], sorted[j]]
      if (a.type === b.type && a.code && b.code && (b.code.startsWith(a.code) || a.code.startsWith(b.code))) {
        parent[root(j)] = root(i)
      }
    }
  }
  const chains = new Map<number, T[]>()
  sorted.forEach((row, index) => {
    const chain = chains.get(root(index)) ?? []
    chain.push(row)
    chains.set(root(index), chain)
  })
  return [...chains.values()]
}

export interface ChainCandidate {
  id: number
  /** The row's own progressive candidate codes, shortest first. */
  series: readonly string[]
}

/**
 * KeyTao hands the shortest free candidate to the higher-priority word. Walk
 * the chain in its new order and give each row the shortest code from its own
 * series that is neither occupied outside the chain nor taken by an earlier
 * row. Codes never come from another word's series, and a row whose series is
 * full gets null: it needs a code typed by the admin, never a shared one.
 */
export function assignChainCodes(
  rows: readonly ChainCandidate[],
  occupied: (code: string) => boolean,
): Map<number, string | null> {
  const taken = new Set<string>()
  const codes = new Map<number, string | null>()
  for (const row of rows) {
    const code = row.series.find(candidate => !taken.has(candidate) && !occupied(candidate)) ?? null
    if (code) taken.add(code)
    codes.set(row.id, code)
  }
  return codes
}
