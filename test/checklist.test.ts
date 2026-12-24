import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyChecklist, buildChecklistGaps } from '../src/checklist.ts'

test('a gap numbered in words of its own is found by that number, as the PR script writes it', () => {
  const body = '- [ ] **1. First.** Why.\n- [ ] **2.1. Second.** Why.\n- [ ] **201. Third.** Why.'
  const gaps = buildChecklistGaps([{ number: '2.1' }, { number: 201 }], ['Fix it', null])
  assert.equal(applyChecklist(body, gaps), '- [ ] **1. First.** Why.\n- [x] **2.1. Second.** Why.\n  **Decision:** Fix it\n- [ ] **201. Third.** Why.')
})
