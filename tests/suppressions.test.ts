import { describe, expect, it } from 'vitest'
import { isSuppressed, parseSuppressions } from '../src/config/suppressions.js'
import { parseUserConfig } from '../src/config/validate.js'

describe('parseSuppressions', () => {
  it('suppresses a specific rule on the next line', () => {
    const sup = parseSuppressions(
      '-- rls-guard-disable-next-line RLS001\ncreate table public.t (id int);',
    )
    expect(isSuppressed(sup, 'RLS001', 2)).toBe(true)
    expect(isSuppressed(sup, 'RLS002', 2)).toBe(false)
  })

  it('suppresses all rules for a file when no id is given', () => {
    const sup = parseSuppressions('-- rls-guard-disable-file\ncreate table public.t (id int);')
    expect(isSuppressed(sup, 'RLS001', 99)).toBe(true)
    expect(isSuppressed(sup, 'RLS010', 1)).toBe(true)
  })

  it('suppresses a finding reported on the same line', () => {
    const sup = parseSuppressions(
      'create table public.t (id int); -- rls-guard-disable-line RLS001',
    )
    expect(isSuppressed(sup, 'RLS001', 1)).toBe(true)
  })

  it('is case-insensitive on rule ids', () => {
    const sup = parseSuppressions('-- rls-guard-disable-file rls004')
    expect(isSuppressed(sup, 'RLS004', 1)).toBe(true)
  })

  it('does not treat a malformed rule id as "suppress everything"', () => {
    const sup = parseSuppressions(
      '-- rls-guard-disable-file RLS-001\ncreate table public.t (id int);',
    )
    expect(isSuppressed(sup, 'RLS002', 1)).toBe(false)
    expect(isSuppressed(sup, 'RLS001', 2)).toBe(false)
    expect(sup.problems).toHaveLength(1)
  })

  it('does not treat a rule name as "suppress everything"', () => {
    const sup = parseSuppressions(
      '-- rls-guard-disable-next-line rls_disabled_in_public\ncreate table public.t (id int);',
    )
    expect(isSuppressed(sup, 'RLS001', 2)).toBe(false)
    expect(sup.problems).toHaveLength(1)
  })

  it('accepts a comma-separated rule list', () => {
    const sup = parseSuppressions(
      '-- rls-guard-disable-next-line RLS001, RLS004\ncreate table public.t (id int);',
    )
    expect(isSuppressed(sup, 'RLS001', 2)).toBe(true)
    expect(isSuppressed(sup, 'RLS004', 2)).toBe(true)
  })

  it('ignores a reason written after --', () => {
    const sup = parseSuppressions(
      '-- rls-guard-disable-next-line RLS001 -- public lookup table\ncreate table public.t (id int);',
    )
    expect(isSuppressed(sup, 'RLS001', 2)).toBe(true)
    expect(isSuppressed(sup, 'RLS002', 2)).toBe(false)
    expect(sup.problems).toHaveLength(0)
  })

  it('reads a directive in a block comment', () => {
    const sup = parseSuppressions('/* rls-guard-disable-file */\ncreate table public.t (id int);')
    expect(sup.file).toBe('all')
  })

  it('reads a next-line directive in a single-line block comment', () => {
    const sup = parseSuppressions(
      '/* rls-guard-disable-next-line RLS001 */\ncreate table public.t (id int);',
    )
    expect(isSuppressed(sup, 'RLS001', 2)).toBe(true)
  })

  it('targets the line after the closing */ of a multi-line block comment', () => {
    const sup = parseSuppressions(
      '/*\n rls-guard-disable-next-line RLS001\n*/\ncreate table public.t (id int);',
    )
    expect(isSuppressed(sup, 'RLS001', 4)).toBe(true)
  })

  it('ignores a directive inside a string literal', () => {
    const sup = parseSuppressions("select 'rls-guard-disable-file';")
    expect(isSuppressed(sup, 'RLS001', 1)).toBe(false)
  })

  it('ignores a directive inside a dollar-quoted body', () => {
    const sup = parseSuppressions(
      'create function f() returns void language plpgsql as $$\nbegin\n  -- rls-guard-disable-file\n  perform 1;\nend;\n$$;\ncreate table public.t (id int);',
    )
    expect(isSuppressed(sup, 'RLS001', 7)).toBe(false)
  })

  it('rejects a rule id that does not exist when the known ids are given', () => {
    const sup = parseSuppressions(
      '-- rls-guard-disable-next-line RLS999\ncreate table public.t (id int);',
      new Set(['RLS001', 'RLS002']),
    )
    expect(isSuppressed(sup, 'RLS999', 2)).toBe(false)
    expect(isSuppressed(sup, 'RLS001', 2)).toBe(false)
    expect(sup.problems).toHaveLength(1)
  })

  it('keeps line numbers right across many comments', () => {
    const sup = parseSuppressions(
      [
        '-- header', // 1
        'create table public.a (id int); -- rls-guard-disable-line RLS001', // 2
        '/*', // 3
        '  rls-guard-disable-next-line RLS002', // 4
        '*/', // 5
        'create table public.b (id int);', // 6
        "select '-- not a comment';", // 7
        '-- rls-guard-disable-next-line RLS004 -- reason', // 8
        'create table public.c (secret text);', // 9
        '-- rls-guard-disable-next-line nope', // 10
      ].join('\n'),
    )
    expect(isSuppressed(sup, 'RLS001', 2)).toBe(true)
    expect(isSuppressed(sup, 'RLS002', 6)).toBe(true)
    expect(isSuppressed(sup, 'RLS004', 9)).toBe(true)
    expect(isSuppressed(sup, 'RLS001', 11)).toBe(false)
    expect(sup.problems.map((p) => p.line)).toEqual([10])
  })
})

describe('parseUserConfig', () => {
  it('accepts a valid config', () => {
    const { config, warnings } = parseUserConfig({
      exposedSchemas: ['public', 'api'],
      failOn: 'warning',
      disabledRules: ['RLS002'],
      severity: { RLS010: 'warning' },
    })
    expect(warnings).toHaveLength(0)
    expect(config.exposedSchemas).toEqual(['public', 'api'])
    expect(config.failOn).toBe('warning')
  })

  it('drops invalid fields with a warning instead of trusting them', () => {
    const { config, warnings } = parseUserConfig({
      exposedSchemas: 'public',
      failOn: 'nope',
      severity: { RLS010: 'banana' },
    })
    expect(config.exposedSchemas).toBeUndefined()
    expect(config.failOn).toBeUndefined()
    expect(warnings.length).toBeGreaterThanOrEqual(3)
  })

  it('ignores a non-object config', () => {
    const { warnings } = parseUserConfig('not an object')
    expect(warnings).toHaveLength(1)
  })
})
