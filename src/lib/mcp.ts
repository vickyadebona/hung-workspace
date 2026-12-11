import type { Workspace } from './access.ts';
import { HttpError } from './access.ts';
import { saveImage } from './files.ts';
import { saveMeetingNote } from './meeting-notes.ts';

/**
 * A small Model Context Protocol server (JSON-RPC over HTTP, no streaming) so Claude, Duet and other MCP clients can work
 * with one person's workspace. Everything goes through the same access layer as the app, so a tool only ever sees what
 * that person can see. Tools: read your tasks, add a task, tick one off, search, read a page, create a page (Personal space only), save meeting notes.
 */
const PROTOCOL = '2025-06-18';
const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];

interface Rpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: any;
}
type Reply = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const TOOLS = [
  {
    name: 'list_tasks',
    description:
      'List the tasks assigned to the user, across all their spaces, soonest due first (undated last). Open tasks only unless include_done is true. Prefer narrowing with due_within_days, list or limit over listing everything.',
    inputSchema: {
      type: 'object',
      properties: {
        include_done: { type: 'boolean', description: 'Also list finished tasks' },
        due_within_days: { type: 'integer', minimum: 0, description: 'Only tasks due in the next N days, plus anything overdue. 0 means today and overdue. Leaves out tasks with no due date.' },
        overdue_only: { type: 'boolean', description: 'Only tasks whose due date has passed' },
        list: { type: 'string', description: 'Only tasks from lists (databases) whose name contains this text, e.g. "Tasks"' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'At most this many (default 25)' },
      },
    },
    annotations: { readOnlyHint: true, title: 'List my tasks' },
  },
  {
    name: 'add_task',
    description: 'Add a task for the user to their "My tasks" list.',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string', description: 'What needs doing' }, due: { type: 'string', description: 'Optional due date, YYYY-MM-DD' } },
      required: ['title'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, title: 'Add a task' },
  },
  {
    name: 'complete_task',
    description: 'Mark a task done (or reopen it with done=false). Use the id from list_tasks.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, done: { type: 'boolean', description: 'true (default) to finish, false to reopen' } },
      required: ['id'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, title: 'Complete a task' },
  },
  {
    name: 'search',
    description: 'Search the titles and text of the pages the user can see. Returns ids to use with read_page.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    annotations: { readOnlyHint: true, title: 'Search pages' },
  },
  {
    name: 'read_page',
    description: 'Read one page as Markdown. For a database it lists the first 50 rows.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    annotations: { readOnlyHint: true, title: 'Read a page' },
  },
  {
    name: 'create_page',
    description:
      'Create a new page in the user\'s Personal space (never a shared space), with a Markdown body. Optionally nest it under an existing Personal-space page by id. Returns the new page id. Use search first to avoid creating duplicates.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        body: { type: 'string', description: 'Page content as Markdown' },
        parent: { type: 'string', description: 'Optional id of a page in your Personal space to nest this under' },
        icon: { type: 'string', description: 'Optional emoji' },
      },
      required: ['title'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, title: 'Create a page' },
  },
  {
    name: 'save_meeting_note',
    description:
      'Save a meeting\'s notes (e.g. from Granola) into the private "Granola notes" database in the user\'s Personal space. The meeting becomes a row (date, topic, link) whose page holds the summary word for word; a transcript, if given, goes in a "Transcript" sub-page. Pass the summary exactly as the notetaker gives it (Markdown: keep its headings, bullets, bold and indentation) and the transcript exactly as given; do not shorten or rewrite either, and do not add quote blocks the notetaker did not use. Large headings are saved as H3 automatically. Saving the same meeting again (same link, or same title and date) never adds a copy, and a page that already has text keeps it, so it is safe to re-run, e.g. to add a transcript later.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The meeting title as the notetaker shows it' },
        date: { type: 'string', description: 'Meeting date, YYYY-MM-DD' },
        topic: { type: 'string', description: 'One of the database\'s Topic options, e.g. TerraScape, Church, Personal, Other' },
        link: { type: 'string', description: 'Link to the note in the notetaker, e.g. https://notes.granola.ai/d/...' },
        summary: { type: 'string', description: 'The full summary, verbatim Markdown' },
        transcript: { type: 'string', description: 'The full transcript, verbatim. Leave out if the notetaker does not provide it' },
      },
      required: ['title'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, title: 'Save meeting notes' },
  },
  {
    name: 'upload_image',
    description:
      'Upload an image (PNG, JPEG, GIF or WebP, up to 4 MB) and get back a url. Put it in a page body as Markdown: ![caption](url). Send the image as base64 text.',
    inputSchema: { type: 'object', properties: { data_base64: { type: 'string', description: 'The image file, base64-encoded' } }, required: ['data_base64'] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, title: 'Upload an image' },
  },
] as const;

const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const asJson = (v: unknown) => text(JSON.stringify(v, null, 2));

function taskOut(t: any) {
  return { id: t.id, title: t.title, due: t.due, status: t.status?.name ?? null, priority: t.priority?.name ?? null, done: t.done, list: t.databaseTitle, space: t.spaceName };
}

async function callTool(ws: Workspace, name: string, args: Record<string, unknown>, now?: Date) {
  switch (name) {
    case 'list_tasks': {
      let tasks = await ws.myTasks();
      if (args.include_done !== true) tasks = tasks.filter((t) => !t.done);
      const list = typeof args.list === 'string' ? args.list.trim().toLowerCase() : '';
      if (list) tasks = tasks.filter((t) => t.databaseTitle.toLowerCase().includes(list));
      const today = (now ?? new Date()).toLocaleDateString('en-CA'); // YYYY-MM-DD in the server's day
      if (args.overdue_only === true) tasks = tasks.filter((t) => t.due && t.due < today);
      if (typeof args.due_within_days === 'number' && Number.isFinite(args.due_within_days)) {
        const end = new Date((now ?? new Date()).getTime() + Math.max(0, Math.floor(args.due_within_days)) * 86_400_000).toLocaleDateString('en-CA');
        tasks = tasks.filter((t) => t.due && t.due <= end);
      }
      tasks = [...tasks].sort((a, b) => (a.due ?? '9999-99-99').localeCompare(b.due ?? '9999-99-99') || a.title.localeCompare(b.title));
      const limit = typeof args.limit === 'number' && args.limit >= 1 ? Math.min(100, Math.floor(args.limit)) : 25;
      const shown = tasks.slice(0, limit).map(taskOut);
      return asJson({ total: tasks.length, shown: shown.length, ...(tasks.length > shown.length ? { note: `${tasks.length - shown.length} more not shown; narrow with due_within_days or list, or raise limit.` } : {}), tasks: shown });
    }
    case 'add_task': {
      const due = typeof args.due === 'string' ? args.due : undefined;
      if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return text('due must look like 2026-12-31', true);
      return asJson({ added: taskOut(await ws.addMyTask(typeof args.title === 'string' ? args.title : '', due)) });
    }
    case 'complete_task': {
      const id = typeof args.id === 'string' ? args.id : '';
      const task = (await ws.myTasks()).find((t) => t.id === id);
      if (!task) return text('No task with that id is assigned to you.', true);
      if (!task.toggle) return text('That task has no status or Done property to change.', true);
      const wantDone = args.done !== false;
      if (task.done === wantDone) return asJson({ task: taskOut(task), unchanged: true });
      await ws.update(id, { props: { [task.toggle.propId]: wantDone ? task.toggle.done : task.toggle.open } });
      const after = (await ws.myTasks()).find((t) => t.id === id);
      return asJson({ task: after ? taskOut(after) : { id, done: wantDone } });
    }
    case 'search': {
      const q = typeof args.query === 'string' ? args.query.trim() : '';
      if (!q) return text('Give something to search for.', true);
      return asJson({ results: (await ws.search(q)).slice(0, 20).map((h) => ({ id: h.id, title: h.title, snippet: h.snippet })) });
    }
    case 'read_page': {
      const id = typeof args.id === 'string' ? args.id : '';
      const page = await ws.get(id);
      if (!page) return text('Page not found.', true);
      if (page.kind === 'database') {
        const found = await ws.database(id);
        if (!found) return text('Page not found.', true);
        const { database, rows } = found;
        const cols = (database.schema ?? []).map((d) => d.name).join(', ');
        const lines = rows.slice(0, 50).map((r) => `- ${r.title} (id ${r.id})`);
        return text(`# ${database.title}\nDatabase. Properties: ${cols}\n\n${lines.join('\n')}${rows.length > 50 ? `\n…and ${rows.length - 50} more` : ''}`);
      }
      return text(`# ${page.title}\n\n${page.body ?? ''}`.slice(0, 60_000));
    }
    case 'create_page': {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      if (!title) return text('Give the page a title.', true);
      const personal = (await ws.spaces()).find((x) => x.kind === 'personal');
      if (!personal) return text('Personal space not found.', true);
      const parent = typeof args.parent === 'string' && args.parent ? args.parent : null;
      if (parent) {
        const p = await ws.get(parent);
        if (!p || p.space !== personal.id || p.kind === 'database') return text('Parent must be a regular page in your Personal space.', true);
      }
      const page = await ws.create({
        space: personal.id,
        title,
        parent,
        body: typeof args.body === 'string' ? args.body.slice(0, 500_000) : '',
        icon: typeof args.icon === 'string' ? args.icon : undefined,
      } as any);
      return asJson({ created: { id: page.id, title: page.title, parent: page.parent ?? null } });
    }
    case 'save_meeting_note': {
      const str = (k: string, max: number) => (typeof args[k] === 'string' ? (args[k] as string).slice(0, max) : undefined);
      try {
        const saved = await saveMeetingNote(ws, {
          title: str('title', 500) ?? '',
          date: str('date', 10),
          topic: str('topic', 100),
          link: str('link', 2000),
          summary: str('summary', 500_000),
          transcript: str('transcript', 2_000_000),
        });
        return asJson({ saved });
      } catch (e) {
        return text(e instanceof Error ? e.message : String(e), true);
      }
    }
    case 'upload_image': {
      const b64 = typeof args.data_base64 === 'string' ? args.data_base64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '') : '';
      if (!b64) return text('Send the image as base64 in data_base64.', true);
      const img = await saveImage(ws.fileStore(), ws.email, Buffer.from(b64, 'base64'));
      return asJson({ url: img.url, markdown: `![](${img.url})` });
    }
    default:
      return null;
  }
}

/** Handle one JSON-RPC message. Returns null for notifications (nothing to send back). */
export async function handleRpc(msg: Rpc, ws: Workspace, now?: Date): Promise<Reply | null> {
  const id = msg?.id ?? null;
  const ok = (result: unknown): Reply => ({ jsonrpc: '2.0', id, result });
  const err = (code: number, message: string): Reply => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(-32600, 'Invalid request');
  if (msg.id === undefined) return null; // a notification, e.g. notifications/initialized
  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return ok({
        protocolVersion: SUPPORTED.includes(asked) ? asked : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'hung-workspace', version: '1.0.0' },
        instructions: 'Your Hung Workspace: read and add your own tasks, search or read your pages, create pages in your Personal space, and save meeting notes (summary and transcript) to your private Granola notes database.',
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS });
    case 'tools/call': {
      const name = msg.params?.name;
      const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
      if (typeof name !== 'string' || !TOOLS.some((t) => t.name === name)) return err(-32602, 'Unknown tool');
      try {
        return ok(await callTool(ws, name, args, now));
      } catch (e) {
        // Problems with what was asked are reported to the model so it can correct itself; anything else is hidden.
        return ok(text(e instanceof HttpError || (e instanceof Error && e.constructor === Error) ? (e as Error).message : 'Something went wrong.', true));
      }
    }
    default:
      return err(-32601, 'Method not found');
  }
}
