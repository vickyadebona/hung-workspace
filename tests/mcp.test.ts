import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FilePageStore } from '../src/lib/storage.ts';
import { Workspace } from '../src/lib/access.ts';
import { createToken, listTokens, revokeToken, verifyToken } from '../src/lib/apitokens.ts';
import { handleRpc } from '../src/lib/mcp.ts';

const VICKY = 'vicky@example.com';
const ANDREW = 'andrew@example.com';
const KEY = 'test-secret';
const ALLOWED = [VICKY, ANDREW];

const fresh = async () => new FilePageStore(await fs.mkdtemp(path.join(os.tmpdir(), 'wn-mcp-')));
const as = (store: FilePageStore, email: string) => new Workspace(store, { email, name: email.split('@')[0] }, ALLOWED);
const call = async (ws: Workspace, name: string, args: Record<string, unknown> = {}, now?: Date) => {
  const r: any = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ws, now);
  const t = r.result.content[0].text as string;
  return { isError: !!r.result.isError, text: t, data: r.result.isError ? null : t.startsWith('{') ? JSON.parse(t) : null };
};

test('a token works for its owner only, is stored hashed, and can be revoked', async () => {
  const store = await fresh();
  const { info, token } = await createToken(store, KEY, VICKY, 'Claude');
  assert.equal(await verifyToken(store, KEY, token), VICKY);
  assert.equal(await verifyToken(store, KEY, token + 'x'), null);
  assert.equal(await verifyToken(store, 'other-secret', token), null);
  // Andrew cannot reuse Vicky's secret under his own name
  const secret = token.split('.')[1];
  assert.equal(await verifyToken(store, KEY, `hw_${Buffer.from(ANDREW).toString('base64url')}.${secret}`), null);
  const sealed = (await store.getIntegration(VICKY, 'api-tokens')) ?? '';
  assert.ok(!sealed.includes(secret));
  assert.deepEqual((await listTokens(store, KEY, VICKY)).map((t) => t.label), ['Claude']);
  assert.equal(await revokeToken(store, KEY, VICKY, info.id), true);
  assert.equal(await verifyToken(store, KEY, token), null);
  assert.equal(await revokeToken(store, KEY, VICKY, info.id), false);
});

test('tokens are capped per person', async () => {
  const store = await fresh();
  for (let i = 0; i < 10; i++) await createToken(store, KEY, VICKY, `t${i}`);
  await assert.rejects(() => createToken(store, KEY, VICKY, 'one too many'), /up to 10/);
});

test('protocol basics: initialize, notifications, tools/list, unknown things', async () => {
  const ws = as(await fresh(), VICKY);
  const init: any = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, ws);
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, ws), null);
  const list: any = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ws);
  assert.deepEqual(list.result.tools.map((t: any) => t.name), ['list_tasks', 'add_task', 'complete_task', 'search', 'read_page', 'create_page', 'upload_image']);
  const nope: any = await handleRpc({ jsonrpc: '2.0', id: 3, method: 'nope' }, ws);
  assert.equal(nope.error.code, -32601);
  const badTool: any = await handleRpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'rm_rf' } }, ws);
  assert.equal(badTool.error.code, -32602);
});

test('add, list and complete a task', async () => {
  const ws = as(await fresh(), VICKY);
  const added = await call(ws, 'add_task', { title: 'Send invoices', due: '2026-12-01' });
  assert.equal(added.data.added.title, 'Send invoices');
  assert.equal((await call(ws, 'add_task', { title: 'x', due: 'tomorrow' })).isError, true);
  assert.equal((await call(ws, 'add_task', { title: '  ' })).isError, true);

  const open = await call(ws, 'list_tasks');
  assert.equal(open.data.total, 1);
  const id = open.data.tasks[0].id;

  const done = await call(ws, 'complete_task', { id });
  assert.equal(done.data.task.done, true);
  assert.equal((await call(ws, 'list_tasks')).data.total, 0);
  assert.equal((await call(ws, 'list_tasks', { include_done: true })).data.total, 1);

  const reopened = await call(ws, 'complete_task', { id, done: false });
  assert.equal(reopened.data.task.done, false);
  assert.equal((await call(ws, 'complete_task', { id: 'nope' })).isError, true);
});

test("one person's connector never sees or changes another person's pages and tasks", async () => {
  const store = await fresh();
  const vicky = as(store, VICKY);
  const andrew = as(store, ANDREW);
  const secret = await vicky.create({ kind: 'page', title: 'Vicky private plan', body: 'zebra-secret' } as any);
  const task = (await call(vicky, 'add_task', { title: 'Vicky only' })).data.added;

  assert.equal((await call(andrew, 'search', { query: 'zebra-secret' })).data.results.length, 0);
  assert.equal((await call(andrew, 'read_page', { id: secret.id })).isError, true);
  assert.equal((await call(andrew, 'complete_task', { id: task.id })).isError, true);
  assert.equal((await call(andrew, 'list_tasks')).data.total, 0);

  assert.equal((await call(vicky, 'search', { query: 'zebra-secret' })).data.results[0].id, secret.id);
  assert.match((await call(vicky, 'read_page', { id: secret.id })).text, /zebra-secret/);
});

test('list_tasks filters, sorts soonest first and caps the list', async () => {
  const ws = as(await fresh(), VICKY);
  const now = new Date('2026-11-18T12:00:00');
  await call(ws, 'add_task', { title: 'No date' });
  await call(ws, 'add_task', { title: 'Late', due: '2026-11-10' });
  await call(ws, 'add_task', { title: 'Soon', due: '2026-11-20' });
  await call(ws, 'add_task', { title: 'Far', due: '2027-02-01' });

  const all = (await call(ws, 'list_tasks', {}, now)).data;
  assert.deepEqual(all.tasks.map((t: any) => t.title), ['Late', 'Soon', 'Far', 'No date']);

  const week = (await call(ws, 'list_tasks', { due_within_days: 7 }, now)).data;
  assert.deepEqual(week.tasks.map((t: any) => t.title), ['Late', 'Soon']); // overdue included, undated left out

  const late = (await call(ws, 'list_tasks', { overdue_only: true }, now)).data;
  assert.deepEqual(late.tasks.map((t: any) => t.title), ['Late']);

  const capped = (await call(ws, 'list_tasks', { limit: 2 }, now)).data;
  assert.equal(capped.shown, 2);
  assert.equal(capped.total, 4);
  assert.match(capped.note, /2 more/);

  assert.equal((await call(ws, 'list_tasks', { list: 'my tasks' }, now)).data.total, 4);
  assert.equal((await call(ws, 'list_tasks', { list: 'nothing like this' }, now)).data.total, 0);
});

test('create_page writes to the Personal space only, optionally nested', async () => {
  const store = await fresh();
  const ws = as(store, VICKY);
  const root = (await call(ws, 'create_page', { title: 'Meetings', body: 'index' })).data.created;
  const child = (await call(ws, 'create_page', { title: 'Standup', body: '## Summary\nHi', parent: root.id })).data.created;
  assert.equal(child.parent, root.id);
  assert.match((await call(ws, 'read_page', { id: child.id })).text, /## Summary/);
  const personal = (await ws.spaces()).find((s) => s.kind === 'personal')!;
  assert.equal((await ws.get(child.id))!.space, personal.id);
  // Andrew cannot see it, nor nest under it
  const andrew = as(store, ANDREW);
  assert.equal((await call(andrew, 'read_page', { id: root.id })).isError, true);
  assert.equal((await call(andrew, 'create_page', { title: 'x', parent: root.id })).isError, true);
  // a page in a shared space is not an acceptable parent
  const hq = await ws.createSpace('Team');
  const shared = await ws.create({ space: hq.id, title: 'Shared' } as any);
  assert.equal((await call(ws, 'create_page', { title: 'x', parent: shared.id })).isError, true);
  assert.equal((await call(ws, 'create_page', { title: '  ' })).isError, true);
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest-of-image')]);

test('upload_image stores real images, refuses everything else, and the url can be used in a page', async () => {
  const store = await fresh();
  const ws = as(store, VICKY);
  const up = (await call(ws, 'upload_image', { data_base64: PNG.toString('base64') })).data;
  assert.match(up.url, /^\/api\/files\/[a-f0-9]{32}$/);
  const file = await store.getFile(up.url.split('/').pop());
  assert.equal(file!.mime, 'image/png');
  assert.deepEqual(file!.data, PNG);
  assert.equal(await store.getFile('../../etc/passwd'), null);
  const page = (await call(ws, 'create_page', { title: 'Slides', body: `Slide 1\n\n${up.markdown}` })).data.created;
  assert.match((await call(ws, 'read_page', { id: page.id })).text, /!\[\]\(\/api\/files\/[a-f0-9]{32}\)/);
  // not an image (even if the caller says so), empty, and too big
  assert.equal((await call(ws, 'upload_image', { data_base64: Buffer.from('<svg onload=alert(1)>').toString('base64') })).isError, true);
  assert.equal((await call(ws, 'upload_image', { data_base64: '' })).isError, true);
  const big = Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]);
  assert.equal((await call(ws, 'upload_image', { data_base64: big.toString('base64') })).isError, true);
});
