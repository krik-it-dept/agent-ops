// Shared by the desktop collector and the Orca worker. Repo task lists are
// explicit file sources and never enter the plan-writing code paths.
import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { basename, dirname, isAbsolute, normalize } from 'node:path'

export interface TaskListSource {
  path: string
  label: string
}

export const MAX_TASK_LISTS = 32
export const MAX_TASK_LIST_BYTES = 4 * 1024 * 1024

/**
 * Task lists offered the first time Agent Ops starts, as [label, repository folder]
 * pairs; only folders that hold a `Task list.md` are added. Empty by default: add
 * your own sources in Settings > Task list sources.
 */
const DEFAULT_PATHS: ReadonlyArray<readonly [string, string]> = []

/** One entry of the list, or null when it is not a full local path to a Task list.md with a label. */
function taskListSource(item: unknown): TaskListSource | null {
  if (!item || typeof item !== 'object' || !('path' in item) || !('label' in item)) return null
  if (typeof item.path !== 'string' || typeof item.label !== 'string') return null
  const source = { path: normalize(item.path.trim()), label: item.label.trim() }
  if (!isAbsolute(source.path) || /^[\\/]{2}/.test(source.path) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(source.path)) ||
      basename(source.path).toLowerCase() !== 'task list.md' ||
      /[\x00-\x1f]/.test(source.path + source.label) ||
      Buffer.byteLength(source.path) > 1024 || !source.label || Buffer.byteLength(source.label) > 120)
    return null
  return source
}

/** Strict: the whole list or null. Used for a list the owner sends from Settings. */
export function parseTaskListSources(value: unknown): TaskListSource[] | null {
  if (!Array.isArray(value) || value.length > MAX_TASK_LISTS) return null
  const sources: TaskListSource[] = []
  const paths = new Set<string>()
  for (const item of value as unknown[]) {
    const source = taskListSource(item)
    if (!source) return null
    const key = taskListId(source.path)
    if (paths.has(key)) return null
    paths.add(key)
    sources.push(source)
  }
  return sources
}

/** Lenient: keeps every valid entry of a saved list and skips only bad or repeated ones. */
export function readTaskListSources(value: unknown): TaskListSource[] {
  if (!Array.isArray(value)) return []
  const sources: TaskListSource[] = []
  const paths = new Set<string>()
  for (const item of value as unknown[]) {
    const source = taskListSource(item)
    if (!source || paths.has(taskListId(source.path))) continue
    paths.add(taskListId(source.path))
    sources.push(source)
    if (sources.length === MAX_TASK_LISTS) break
  }
  return sources
}

export function taskListId(path: string): string {
  const normalized = normalize(path)
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized
  return createHash('sha256').update(key).digest('hex').slice(0, 24)
}

export function defaultTaskLists(): TaskListSource[] {
  return DEFAULT_PATHS.flatMap(([label, root]) => {
    const path = normalize(`${root}/Task list.md`)
    try {
      return lstatSync(path).isFile() ? [{ path, label }] : []
    } catch {
      return []
    }
  })
}

export type TaskListProblem = 'missing' | 'too-large' | 'link' | 'unreadable'
export const TASK_LIST_PROBLEM_TEXT: Record<TaskListProblem, string> = {
  missing: 'Not found',
  'too-large': 'Too large (over 4 MiB)',
  link: 'Not read: the path goes through a link',
  unreadable: 'Cannot be read'
}

/** Check each ancestor before the file itself so directory junctions are refused too. */
export async function checkTaskList(path: string): Promise<{ info: Stats } | { problem: TaskListProblem }> {
  try {
    const parents: string[] = []
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      parents.unshift(dir)
      if (dirname(dir) === dir) break
    }
    for (const dir of parents) {
      const info = await lstat(dir)
      if (info.isSymbolicLink()) return { problem: 'link' }
      if (!info.isDirectory()) return { problem: 'missing' }
    }
    const info = await lstat(path)
    if (info.isSymbolicLink()) return { problem: 'link' }
    if (!info.isFile()) return { problem: 'missing' }
    if (info.size > MAX_TASK_LIST_BYTES) return { problem: 'too-large' }
    return { info }
  } catch (error) {
    const code = (error as { code?: string }).code
    return { problem: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable' }
  }
}

export async function inspectTaskList(path: string): Promise<Stats | null> {
  const result = await checkTaskList(path)
  return 'info' in result ? result.info : null
}

const STATUS: Record<string, string> = {
  '\u2705': 'done', '\u26a0': 'partial', '\u274c': 'blocked', '\u23f8': 'waiting',
  '\u{1f504}': 'doing', '\u2b1c': 'todo', 'x': 'done', ' ': 'todo'
}

/**
 * Adapt dated sections and their bullets while keeping original source line numbers.
 * The files' own convention: ✅ done, ⚠️ partly done, ❌ blocked, no mark = not started.
 * An unmarked bullet counts as a step only at the top level; indented ones are notes.
 */
export function normalizeTaskList(text: string): string {
  let fence = ''
  return text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line, index) => {
    // Fenced code is an example, never a step or a section: it is dropped.
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line)
    if (marker) {
      if (!fence) fence = marker[1]!
      else if (marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = ''
      return ''
    }
    if (fence) return ''
    const heading = /^##\s+(.+)/.exec(line)
    if (heading) return `## M${index + 1}: ${heading[1]}`
    const bullet = /^\s*[-*+]\s+(?:\[([ x])\]|([\u2705\u26a0\u274c\u23f8\u{1f504}\u2b1c])\uFE0F?)\s*(\S.*)$/iu.exec(line)
    if (bullet) return `- [${STATUS[(bullet[1] ?? bullet[2])!.toLowerCase()]}] ${bullet[3]}`
    const plain = /^[-*+]\s+(?![\u2705\u26a0\u274c\u23f8\u{1f504}\u2b1c])(\S.*)$/u.exec(line)
    return plain ? `- [todo] ${plain[1]}` : ''
  }).join('\n')
}

export interface TaskListFile {
  source: string
  modifiedAt: number
  revision: string
}

/** The normalized file, or why it was not read. Never follows a link, never reads past the cap. */
export async function readTaskList(path: string, signal?: AbortSignal): Promise<TaskListFile | { problem: TaskListProblem }> {
  const initial = await checkTaskList(path)
  if ('problem' in initial) return initial
  try {
    signal?.throwIfAborted()
    const handle = await open(path, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.ino !== initial.info.ino || info.dev !== initial.info.dev) return { problem: 'unreadable' }
      const buffer = Buffer.alloc(Math.min(info.size, MAX_TASK_LIST_BYTES) + 1)
      let offset = 0
      while (offset < buffer.length) {
        signal?.throwIfAborted()
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset > MAX_TASK_LIST_BYTES) return { problem: 'too-large' }
      const current = await checkTaskList(path)
      if ('problem' in current) return current
      if (current.info.ino !== info.ino || current.info.dev !== info.dev ||
          current.info.size !== offset || current.info.mtimeMs !== info.mtimeMs) return { problem: 'unreadable' }
      const bytes = buffer.subarray(0, offset)
      return {
        source: normalizeTaskList(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
        modifiedAt: info.mtimeMs,
        revision: createHash('sha256').update(bytes).digest('hex')
      }
    } finally {
      await handle.close()
    }
  } catch {
    signal?.throwIfAborted()
    return { problem: 'unreadable' }
  }
}

export type TaskListState = 'Done' | 'Blocked' | 'In progress' | 'Partly done' | 'Not started'

/**
 * The state of a task list: the file is a log with the newest section first, so only
 * the statuses of that section count (all statuses when the file has no section).
 */
export function taskListState(statuses: readonly string[]): TaskListState {
  if (statuses.includes('blocked')) return 'Blocked'
  if (statuses.length && statuses.every((s) => s === 'done')) return 'Done'
  if (statuses.includes('doing')) return 'In progress'
  if (statuses.includes('partial')) return 'Partly done'
  if (statuses.includes('done')) return 'In progress'
  return 'Not started'
}

/** The newest section of a normalized task list: from its first `## ` heading to the next. */
export function newestSection(normalized: string): string {
  const lines = normalized.split('\n')
  const start = lines.findIndex((l) => /^##\s/.test(l))
  if (start < 0) return normalized
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l))
  return lines.slice(start, end < 0 ? undefined : end).join('\n')
}
