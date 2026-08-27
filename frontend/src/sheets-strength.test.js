import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('./sheets.jsx', import.meta.url), 'utf8')

describe('finish summary estimated-1RM aggregation', () => {
  it('groups duplicate active occurrences before making one exact-ID record decision', () => {
    expect(source).toContain('const entriesById = new Map()')
    expect(source).toContain('entriesById.forEach((entries, id) => {')
    expect(source).toContain('is1RMRecord(st, id, entries)')
    expect(source).toContain("e1prs.push({ id, ...rec })")
    expect(source).not.toContain('is1RMRecord(st, e.id, e)')
  })
})
