import type { Workspace } from './access.ts';
import type { PageMeta } from './storage.ts';

/**
 * Meeting notes (from Granola or any other notetaker) kept in a private "Granola notes" database in the user's Personal
 * space. Each meeting is a row (date, topic, link) whose own page holds the summary word for word (the notetaker's
 * Markdown and lists kept, main headings made H3). A transcript, when there is one, goes in a "Transcript" sub-page because it is
 * long. So the notes outlive the notetaker.
 *
 * Saving the same meeting again (matched by its link, else by title and date) never makes a copy. The summary is only
 * written to an empty page, so a sync can re-run without undoing edits; a transcript can be added later.
 */
export const MEETING_DB_TITLE = 'Granola notes';

const SCHEMA = [
  { id: 'date', name: 'Date', type: 'date' },
  {
    id: 'topic',
    name: 'Topic',
    type: 'select',
    options: [
      { id: 'terra', name: 'TerraScape', color: 'green' },
      { id: 'church', name: 'Church', color: 'purple' },
      { id: 'personal', name: 'Personal', color: 'blue' },
      { id: 'other', name: 'Other', color: 'gray' },
    ],
  },
  { id: 'link', name: 'Granola link', type: 'url' },
];
const VIEWS = [
  { id: 'all', name: 'All notes', type: 'table', filters: [], sorts: [{ propId: 'date', dir: 'desc' }] },
  { id: 'bytopic', name: 'By topic', type: 'board', groupBy: 'topic', filters: [], sorts: [{ propId: 'date', dir: 'desc' }] },
];

export interface MeetingNoteInput {
  title: string;
  date?: string; // YYYY-MM-DD
  topic?: string; // a Topic option name, e.g. "Church"
  link?: string;
  summary?: string; // Markdown; only heading sizes change (see summaryMarkdown)
  transcript?: string; // plain text or Markdown, stored as is
}

export interface MeetingNoteResult {
  id: string;
  created: boolean;
  /** 'kept' means the page already had text, so it was left alone. */
  summary: 'saved' | 'kept' | 'none';
  transcriptPage: string | null;
}

/** A link without tracking parameters or a trailing slash, so the same note always matches. */
export function normalizeLink(link: string): string {
  try {
    const u = new URL(link.trim());
    u.search = '';
    u.hash = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    return link.trim();
  }
}

/**
 * Some notetaker summaries use H1 for their sections, which is bigger than the page needs. Shift every heading down by
 * the same amount so the largest one is H3 and sub-headings stay below it. Summaries already at H3 or smaller, and
 * code blocks, are untouched.
 */
export function summaryMarkdown(text: string): string {
  let fence = '';
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = '';
      return { line, level: 0 };
    }
    if (mark) {
      fence = mark;
      return { line, level: 0 };
    }
    return { line, level: line.match(/^ {0,3}(#{1,6})(?=\s|$)/)?.[1].length ?? 0 };
  });
  const top = Math.min(...lines.filter((l) => l.level).map((l) => l.level), 3);
  const shift = 3 - top;
  return lines
    .map(({ line, level }) => (level && shift ? line.replace(/#+/, '#'.repeat(Math.min(level + shift, 6))) : line))
    .join('\n');
}

/**
 * A transcript is plain lines ("[10:02:11] Speaker: words"). In Markdown, lines that touch merge into one paragraph, so
 * each line gets its own paragraph; the words are not changed.
 */
export function transcriptMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l !== '')
    .join('\n\n');
}

async function findOrCreateDatabase(ws: Workspace): Promise<PageMeta> {
  const personal = ws.personalId;
  const found = (await ws.list(personal)).find((p) => p.kind === 'database' && p.title === MEETING_DB_TITLE && !p.database);
  if (found) return found;
  const db = await ws.create({ space: personal, kind: 'database', title: MEETING_DB_TITLE, icon: '🥣', schema: SCHEMA });
  return ws.update(db.id, { views: VIEWS });
}

export async function saveMeetingNote(ws: Workspace, input: MeetingNoteInput): Promise<MeetingNoteResult> {
  const title = input.title.trim();
  if (!title) throw new Error('Give the meeting a title.');
  if (input.date && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error('date must look like 2026-12-31');

  const db = await findOrCreateDatabase(ws);
  const schema = db.schema ?? [];
  const byName = (name: string) => schema.find((d) => d.name.toLowerCase() === name.toLowerCase());
  const dateDef = byName('Date');
  const topicDef = byName('Topic');
  const linkDef = byName('Granola link') ?? schema.find((d) => d.type === 'url');

  const props: Record<string, unknown> = {};
  if (dateDef && input.date) props[dateDef.id] = input.date;
  if (linkDef && input.link) props[linkDef.id] = normalizeLink(input.link);
  if (topicDef?.type === 'select' && input.topic) {
    const opts = topicDef.options ?? [];
    const want = input.topic.trim().toLowerCase();
    const opt = opts.find((o) => o.name.toLowerCase() === want) ?? opts.find((o) => o.name === 'Other');
    if (opt) props[topicDef.id] = opt.id;
  }

  // Same meeting already saved? Match by link first, then by title and date.
  const all = await ws.list(db.space);
  const rows = all.filter((p) => p.database === db.id);
  const link = input.link ? normalizeLink(input.link) : '';
  let row =
    (link && linkDef ? rows.find((r) => typeof r.props?.[linkDef.id] === 'string' && normalizeLink(String(r.props[linkDef.id])) === link) : undefined) ??
    rows.find((r) => r.title === title && (!dateDef || !input.date || r.props?.[dateDef.id] === input.date));

  const created = !row;
  if (!row) row = await ws.create({ database: db.id, title, props });
  else row = await ws.update(row.id, { title, props });

  // The transcript's sub-page, reused so a second save replaces the text instead of adding a copy.
  let transcript = all.find((p) => p.parent === row!.id && p.title === 'Transcript') ?? null;
  if (input.transcript?.trim()) {
    const body = transcriptMarkdown(input.transcript);
    transcript = transcript
      ? await ws.update(transcript.id, { body })
      : await ws.create({ parent: row.id, title: 'Transcript', icon: '💬', body });
  }

  // The page itself: the summary, then a link to the transcript (the form the editor saves page blocks in).
  const before = (await ws.get(row.id))?.body ?? '';
  const isTranscriptLink = (line: string) => !!transcript && line.trim().endsWith(`](/p/${transcript.id})`);
  const existing = before.split('\n').filter((line) => !isTranscriptLink(line)).join('\n').trim();
  const incoming = summaryMarkdown(input.summary ?? '').trim();
  const summary = !incoming ? 'none' : existing ? 'kept' : 'saved';
  let body = before;
  if (summary === 'saved') body = incoming + '\n';
  if (transcript && !body.split('\n').some(isTranscriptLink)) {
    body = `${body.trim()}\n\n[${transcript.icon || '📄'} ${transcript.title}](/p/${transcript.id})\n`.trimStart();
  }
  if (body !== before) await ws.update(row.id, { body });

  return { id: row.id, created, summary, transcriptPage: transcript?.id ?? null };
}
