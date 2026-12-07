/**
 * Inline suppression directives embedded in SQL comments:
 *
 *   -- rls-guard-disable-file              (whole file, all rules)
 *   -- rls-guard-disable-file RLS001 RLS004
 *   -- rls-guard-disable-next-line RLS001  (the statement on the next line)
 *   -- rls-guard-disable-line RLS001       (a finding reported on this line)
 *   /* rls-guard-disable-next-line RLS001 *\/  (block comments work too)
 *
 * Rule ids may be separated by spaces or commas. Anything after a second `--`
 * is a free-form reason and is ignored:
 *
 *   -- rls-guard-disable-next-line RLS001, RLS004 -- public lookup table
 *
 * A directive with no rule ids suppresses every rule. A word that is not a
 * known rule id (`RLS-001`, a rule name, `RLS999`) never widens to "all": it
 * suppresses nothing and is reported as a problem (a scan warning), so coverage
 * is never silently lost wholesale by a typo.
 *
 * Only real comments are read. Text inside string literals and `$$ … $$`
 * bodies is ignored, even when it looks like a directive.
 *
 * `disable-next-line` targets the line after the comment ends — for a
 * multi-line block comment that is the line after the closing delimiter.
 */

import { lexSql } from '../parser/splitter.js'

export type RuleSet = Set<string> | 'all'

export interface SuppressionProblem {
  /** 1-based line of the directive. */
  line: number
  message: string
}

export interface FileSuppressions {
  file: RuleSet | null
  line: Map<number, RuleSet>
  /** Directives with words that could not be read as rule ids. */
  problems: SuppressionProblem[]
}

const FILE_RE = /rls-guard-disable-file\b(.*)/i
const NEXT_LINE_RE = /rls-guard-disable-next-line\b(.*)/i
const SAME_LINE_RE = /rls-guard-disable-line\b(.*)/i
const RULE_ID_RE = /^RLS\d+$/i

interface ParsedRuleList {
  rules: RuleSet
  /** Words that were not accepted as rule ids. */
  unknown: string[]
}

function parseRuleList(rest: string, knownRuleIds?: ReadonlySet<string>): ParsedRuleList {
  const reasonAt = rest.indexOf('--')
  const list = reasonAt >= 0 ? rest.slice(0, reasonAt) : rest
  const words = list.split(/[\s,]+/).filter((w) => w.length > 0)
  if (words.length === 0) return { rules: 'all', unknown: [] }

  const rules = new Set<string>()
  const unknown: string[] = []
  for (const word of words) {
    const id = word.toUpperCase()
    if (RULE_ID_RE.test(word) && (!knownRuleIds || knownRuleIds.has(id))) {
      rules.add(id)
    } else {
      unknown.push(word)
    }
  }
  return { rules, unknown }
}

function merge(existing: RuleSet | undefined, incoming: RuleSet): RuleSet {
  if (!existing) return incoming
  if (existing === 'all' || incoming === 'all') return 'all'
  return new Set([...existing, ...incoming])
}

function problemMessage(directive: string, unknown: string[]): string {
  const words = unknown.map((w) => `"${w}"`).join(', ')
  const verb = unknown.length === 1 ? 'is not a known rule id' : 'are not known rule ids'
  return `${directive}: ${words} ${verb} and suppress nothing. List rule ids like RLS001 (comma or space separated) and put any reason after "--".`
}

/** Number of `\n` in `content` within `[from, to)`. */
function newlinesBetween(content: string, from: number, to: number): number {
  let count = 0
  let at = content.indexOf('\n', from)
  while (at !== -1 && at < to) {
    count++
    at = content.indexOf('\n', at + 1)
  }
  return count
}

export function parseSuppressions(
  content: string,
  knownRuleIds?: ReadonlySet<string>,
): FileSuppressions {
  const result: FileSuppressions = { file: null, line: new Map(), problems: [] }

  // Comments come in file order, so count lines from the previous comment
  // instead of from the top of the file each time.
  let countedTo = 0
  let linesBefore = 0
  for (const comment of lexSql(content).comments) {
    const body = content.slice(comment.start, comment.end)
    linesBefore += newlinesBetween(content, countedTo, comment.start)
    countedTo = comment.start
    const firstLine = linesBefore + 1
    const pieces = body.split('\n')
    // The line the comment ends on (the closing line of a multi-line block).
    const lastLine = firstLine + pieces.length - 1

    pieces.forEach((text, idx) => {
      const lineNo = firstLine + idx

      const apply = (
        match: RegExpExecArray | null,
        directive: string,
        assign: (rules: RuleSet) => void,
      ) => {
        if (!match) return
        const parsed = parseRuleList(match[1] ?? '', knownRuleIds)
        if (parsed.unknown.length > 0) {
          result.problems.push({ line: lineNo, message: problemMessage(directive, parsed.unknown) })
        }
        assign(parsed.rules)
      }

      apply(FILE_RE.exec(text), 'rls-guard-disable-file', (rules) => {
        result.file = merge(result.file ?? undefined, rules)
      })
      apply(NEXT_LINE_RE.exec(text), 'rls-guard-disable-next-line', (rules) => {
        const target = lastLine + 1
        result.line.set(target, merge(result.line.get(target), rules))
      })
      apply(SAME_LINE_RE.exec(text), 'rls-guard-disable-line', (rules) => {
        result.line.set(lineNo, merge(result.line.get(lineNo), rules))
      })
    })
  }

  return result
}

function inSet(set: RuleSet, ruleId: string): boolean {
  return set === 'all' || set.has(ruleId.toUpperCase())
}

export function isSuppressed(sup: FileSuppressions, ruleId: string, line: number): boolean {
  if (sup.file && inSet(sup.file, ruleId)) return true
  const lineSet = sup.line.get(line)
  return lineSet != null && inSet(lineSet, ruleId)
}
