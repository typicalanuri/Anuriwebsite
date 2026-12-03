/**
 * quotes-tone eval (plan §7): drafts N quotes over N consecutive dates (first
 * drafts only: no rewrite, no fallback), then judges each against the tone
 * rubric. Target: ≥ 90% pass. Writes a report for a person to spot-check.
 *
 * This spends Claude credits (about $0.03 per quote), so it only runs with --confirm:
 *   npm run eval:quotes -- --confirm            (50 quotes, about $1.50)
 *   npm run eval:quotes -- --confirm --count 10
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { agentsConfig } from '../config.ts'
import { addDays, todayIn } from '../dates.ts'
import { checkQuoteText, normalizeQuote } from '../graphs/quotes/checks.ts'
import { QUOTE_SKILL, claudeQuoteModels } from '../graphs/quotes/models.ts'
import { themeForDate } from '../graphs/quotes/nodes.ts'
import { loadSkill } from '../skills/load-skill.ts'

const TARGET = 0.9
const CONCURRENCY = 5
const COST_PER_QUOTE = 0.03

const args = process.argv.slice(2)
const countArg = args.indexOf('--count')
const count = countArg >= 0 ? Number(args[countArg + 1]) : 50

if (!Number.isInteger(count) || count < 1) throw new Error('--count must be a positive whole number')
if (!args.includes('--confirm')) {
  console.log(`This drafts and judges ${count} quotes with Claude: about $${(count * COST_PER_QUOTE).toFixed(2)}.`)
  console.log('Re-run with --confirm to go ahead:  npm run eval:quotes -- --confirm')
  process.exit(0)
}
if (!agentsConfig.claudeApiKey) throw new Error('CLAUDE_API_KEY is not set (put it in .env.local)')

// Drafts use the production model; the judge is the stronger model, so the
// production reviewer (Sonnet) isn't grading the same way it filters.
const drafter = claudeQuoteModels()
const judge = claudeQuoteModels({ reviewModel: agentsConfig.modelQuote })

interface Row {
  date: string
  theme: string
  text: string
  ruleProblems: string[]
  judgePass: boolean
  judgeReasons: string[]
  error?: string
}

async function evaluate(date: string): Promise<Row> {
  const theme = themeForDate(date)
  try {
    const text = normalizeQuote(await drafter.draft({ theme, recent: [], feedback: [] }))
    const ruleProblems = checkQuoteText(text)
    const verdict = await judge.review({ text, theme })
    return { date, theme, text, ruleProblems, judgePass: verdict.pass, judgeReasons: verdict.reasons }
  } catch (error) {
    return { date, theme, text: '', ruleProblems: [], judgePass: false, judgeReasons: [], error: String(error) }
  }
}

const passes = (r: Row) => !r.error && r.ruleProblems.length === 0 && r.judgePass
const cell = (text: string) => text.replace(/\|/g, '\\|')

const start = todayIn()
const dates = Array.from({ length: count }, (_, i) => addDays(start, i))
const rows: Row[] = []
for (let i = 0; i < dates.length; i += CONCURRENCY) {
  rows.push(...(await Promise.all(dates.slice(i, i + CONCURRENCY).map(evaluate))))
  process.stdout.write(`\r${rows.length}/${count} quotes`)
}
process.stdout.write('\n')

const passed = rows.filter(passes).length
const rate = passed / rows.length
const errors = rows.filter((r) => r.error).length

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = new URL('./results/', import.meta.url)
await mkdir(outDir, { recursive: true })
const report = [
  `# quotes-tone, ${new Date().toISOString()}`,
  '',
  `Draft model: ${agentsConfig.modelQuote} · judge: ${agentsConfig.modelQuote} · quote guide version: ${loadSkill(QUOTE_SKILL).version}`,
  `**Pass rate: ${(rate * 100).toFixed(0)}%** (${passed}/${rows.length}, target ${TARGET * 100}%)${errors ? ` · ${errors} errors` : ''}`,
  '',
  'Spot-check: mark any row where you disagree with the verdict.',
  '',
  '| Date | Theme | Quote | Verdict | Why |',
  '|---|---|---|---|---|',
  ...rows.map((r) => {
    const why = r.error ?? [...r.ruleProblems, ...r.judgeReasons].join('; ')
    return `| ${r.date} | ${r.theme} | ${cell(r.text)} | ${passes(r) ? 'pass' : 'FAIL'} | ${cell(why)} |`
  }),
  '',
].join('\n')
const reportUrl = new URL(`quotes-tone-${stamp}.md`, outDir)
await writeFile(reportUrl, report)
await writeFile(new URL(`quotes-tone-${stamp}.json`, outDir), JSON.stringify(rows, null, 2))

console.log(`Pass rate ${(rate * 100).toFixed(0)}% (${passed}/${rows.length}), target ${TARGET * 100}%: ${rate >= TARGET ? 'MET' : 'NOT MET'}`)
console.log(`Report: ${reportUrl.pathname}`)
process.exitCode = rate >= TARGET ? 0 : 1
