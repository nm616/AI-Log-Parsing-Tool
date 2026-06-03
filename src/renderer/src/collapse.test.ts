import { describe, it, expect } from 'vitest'
import { buildCollapseModel } from './collapse'
import type { DupRun } from '@shared/types'

// Lines 0..9; run A = lines 2,3,4 (len 3); run B = lines 7,8 (len 2).
const runs: DupRun[] = [
  { start: 2, len: 3 },
  { start: 7, len: 2 }
]

describe('buildCollapseModel', () => {
  it('folds all runs by default', () => {
    const m = buildCollapseModel(runs, new Set([2, 7]), 10)
    expect(m.displayCount).toBe(7) // 10 - (2 hidden in A) - (1 hidden in B)

    // display row -> line
    expect(m.resolve(0)).toEqual({ line: 0, headerLen: null })
    expect(m.resolve(1)).toEqual({ line: 1, headerLen: null })
    expect(m.resolve(2)).toEqual({ line: 2, headerLen: 3 }) // header A
    expect(m.resolve(3)).toEqual({ line: 5, headerLen: null }) // first line after A
    expect(m.resolve(4)).toEqual({ line: 6, headerLen: null })
    expect(m.resolve(5)).toEqual({ line: 7, headerLen: 2 }) // header B
    expect(m.resolve(6)).toEqual({ line: 9, headerLen: null })

    // line -> display row (lines inside a folded run map to its header)
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(m.displayForLine)).toEqual([
      0, 1, 2, 2, 2, 3, 4, 5, 5, 6
    ])
  })

  it('expands a single run while others stay folded', () => {
    const m = buildCollapseModel(runs, new Set([7]), 10) // A expanded, B folded
    expect(m.displayCount).toBe(9) // only B hides 1
    expect(m.resolve(2)).toEqual({ line: 2, headerLen: null }) // A line shown normally
    expect(m.resolve(7)).toEqual({ line: 7, headerLen: 2 }) // header B
    expect(m.resolve(8)).toEqual({ line: 9, headerLen: null })
    expect(m.displayForLine(8)).toBe(7) // inside folded B -> its header
    expect(m.displayForLine(9)).toBe(8)
  })

  it('is identity when nothing is collapsed', () => {
    const m = buildCollapseModel(runs, new Set(), 10)
    expect(m.displayCount).toBe(10)
    expect(m.resolve(4)).toEqual({ line: 4, headerLen: null })
    expect(m.displayForLine(4)).toBe(4)
  })
})
