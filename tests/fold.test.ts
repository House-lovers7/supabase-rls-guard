import { describe, expect, it } from 'vitest'
import { foldStatements, tableKey } from '../src/core/schema-state.js'
import type { Statement } from '../src/core/types.js'
import { parseSql } from '../src/parser/index.js'

async function statementsOf(...sqls: string[]): Promise<Statement[]> {
  const all: Statement[] = []
  for (const [i, sql] of sqls.entries()) {
    const { statements } = await parseSql(sql, `migration_${i}.sql`, 'auto')
    all.push(...statements)
  }
  return all
}

describe('schema folding across migrations', () => {
  it('treats RLS enabled in a later migration as correct (no false positive)', async () => {
    const stmts = await statementsOf(
      'create table public.todos (id int);',
      'alter table public.todos enable row level security;',
    )
    const state = foldStatements(stmts, ['public'])
    expect(state.tables.get(tableKey('public', 'todos'))?.rlsEnabled).toBe(true)
  })

  it('records a disable event and flips rlsEnabled back to false', async () => {
    const stmts = await statementsOf(
      'create table public.t (id int); alter table public.t enable row level security;',
      'alter table public.t disable row level security;',
    )
    const state = foldStatements(stmts, ['public'])
    expect(state.tables.get(tableKey('public', 't'))?.rlsEnabled).toBe(false)
    expect(state.rlsDisabledEvents).toHaveLength(1)
  })

  it('marks dropped tables', async () => {
    const stmts = await statementsOf('create table public.t (id int); drop table public.t;')
    const state = foldStatements(stmts, ['public'])
    expect(state.tables.get(tableKey('public', 't'))?.dropped).toBe(true)
  })

  it('does not duplicate a table created with IF NOT EXISTS', async () => {
    const stmts = await statementsOf(
      'create table public.t (id int, a text);',
      'create table if not exists public.t (id int);',
    )
    const state = foldStatements(stmts, ['public'])
    expect(state.tables.size).toBe(1)
    expect(state.tables.get(tableKey('public', 't'))?.columns).toHaveLength(2)
  })

  it('attaches policies to the right table and removes them on drop policy', async () => {
    const stmts = await statementsOf(
      'create table public.t (id int); alter table public.t enable row level security;',
      'create policy p on public.t for select to authenticated using (true);',
      'drop policy p on public.t;',
    )
    const state = foldStatements(stmts, ['public'])
    expect(state.tables.get(tableKey('public', 't'))?.policies).toHaveLength(0)
  })
})

describe('DROP TABLE clears table state', () => {
  it('drops RLS flags, columns, policies and grants with the table', async () => {
    const stmts = await statementsOf(
      'create table public.t (id int); alter table public.t enable row level security; alter table public.t force row level security;',
      'create policy p on public.t for select to authenticated using (true); grant select on public.t to anon;',
      'drop table public.t;',
    )
    const t = foldStatements(stmts, ['public']).tables.get(tableKey('public', 't'))
    expect(t?.dropped).toBe(true)
    expect(t?.created).toBe(false)
    expect(t?.rlsEnabled).toBe(false)
    expect(t?.rlsForced).toBe(false)
    expect(t?.columns).toHaveLength(0)
    expect(t?.policies).toHaveLength(0)
    expect(t?.grants).toHaveLength(0)
  })
})

describe('ALTER POLICY does not mutate the parsed CREATE POLICY statement', () => {
  it('leaves the CREATE statement policy untouched', async () => {
    const stmts = await statementsOf(
      'create table public.t (id int); alter table public.t enable row level security;\ncreate policy p on public.t for select to authenticated using (auth.uid() is not null);',
      'alter policy p on public.t using (true);',
    )
    const state = foldStatements(stmts, ['public'])
    expect(state.tables.get(tableKey('public', 't'))?.policies[0]?.usingAlwaysTrue).toBe(true)
    const create = stmts.find((s) => s.kind === 'createPolicy')
    expect(create?.kind === 'createPolicy' && create.policy.usingAlwaysTrue).toBe(false)
  })
})
