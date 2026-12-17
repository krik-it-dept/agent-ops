// A small reader for task-plan files (<tasks>/<workspace>/<plan>.md). It follows the
// app's parser (src/main/modules/plans/parse.ts) for the parts the panel shows:
// the top `Status:` label and the checklist steps. Fenced code is skipped.

export interface PlanSteps {
  label: string
  steps: { status: string; text: string }[]
}

const MARKS: [string, string][] = [
  ['⬜', 'todo'],
  ['🔄', 'doing'],
  ['✅', 'done'],
  ['⚠', 'partial'],
  ['❌', 'blocked']
]
const WORD = /^(?:[-*]\s*)?\[(todo|doing|done|partial|blocked|waiting)\]\s*(.*)$/is

export function parsePlan(source: string): PlanSteps {
  const out: PlanSteps = { label: '', steps: [] }
  let fence = ''
  let inHeader = true
  for (const raw of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const l = raw.trim()
    const f = /^(`{3,}|~{3,})/.exec(l)?.[1]
    if (f) {
      if (!fence) fence = f
      else if (f[0] === fence[0] && f.length >= fence.length && l.slice(f.length).trim() === '')
        fence = ''
      continue
    }
    if (fence) continue
    if (/^#{2,4}\s/.test(l)) inHeader = false
    if (inHeader && !out.label) {
      const m = /^(?:status|trạng thái):\s*(.*)$/i.exec(l)
      if (m) out.label = m[1]!.trim()
    }
    let status = ''
    let text = ''
    const word = WORD.exec(l)
    if (word) {
      status = word[1]!.toLowerCase()
      text = word[2]!
    } else {
      const mark = MARKS.find(([m]) => l.startsWith(m))
      if (!mark) continue
      status = mark[1]
      text = l.slice(mark[0].length).replace(/^\s*\uFE0F/, '')
    }
    text = text
      .replace(/\s*<!--[\s\S]*?-->\s*$/, '')
      .replace(/\s*~\s*\d+(?:[.,]\d+)?\s*(p|ph|phút|m|min|h|g|giờ|d|ngày)(?![\p{L}])/giu, '')
      .trim()
    out.steps.push({ status, text: text.slice(0, 300) })
  }
  return out
}
