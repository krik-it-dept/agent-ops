// Parses bot journal lines: `- 2026-12-14 | item #7 | done | <title>`.

import type { BotJournalEntry } from '../../../shared/contracts';

const LINE =
  /^\s*[-*]\s+(\d{4}-\d{2}-\d{2})\s*\|\s*(?:item\s+#(\d+)|[^|]*?)\s*\|\s*([^|]+?)\s*\|\s*(.+?)\s*$/i;

export function parseJournalLine(line: string): BotJournalEntry | null {
  const match = LINE.exec(line);
  if (!match) return null;
  return {
    date: match[1]!,
    item: match[2] ? Number(match[2]) : null,
    status: match[3]!.toLowerCase(),
    title: match[4]!.slice(0, 500),
  };
}

/** Entries from all given journal texts, newest date first; same-day order is newest last line first. */
export function parseJournal(texts: string[], limit = 500): BotJournalEntry[] {
  const entries: { entry: BotJournalEntry; order: number }[] = [];
  let order = 0;
  for (const text of texts)
    for (const line of text.split(/\r?\n/)) {
      const entry = parseJournalLine(line);
      if (entry) entries.push({ entry, order: order++ });
    }
  entries.sort((a, b) =>
    a.entry.date === b.entry.date
      ? b.order - a.order
      : b.entry.date.localeCompare(a.entry.date),
  );
  return entries.slice(0, limit).map((e) => e.entry);
}
