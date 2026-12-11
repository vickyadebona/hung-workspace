import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { filterSuggestionItems } from '@blocknote/core';
import { SuggestionMenuController, getDefaultReactSlashMenuItems, useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import { cn } from '@/lib/utils';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { FileTextIcon, Table2Icon } from 'lucide-react';
import { api, type Page, type PageMeta } from './api';
import { Banner, PageHeading, pageShell } from './page-layout';
import { childPageIds, childPagesToLinks, linkParagraphsToChildPages } from './childpage-blocks';
import { pageRegistry, pageSchema } from './childpage';

type SaveState = 'saved' | 'saving' | 'error' | 'conflict';

interface Props {
  page: Page;
  theme: 'light' | 'dark';
  onMeta: (id: string, patch: { title?: string; icon?: string; updatedAt?: string }) => void;
  onReload: () => void;
  extra?: ReactNode;
  /** Pages directly inside this one. */
  subpages?: PageMeta[];
  /** Where the "Saved" indicator goes (the top bar), like Notion. */
  statusSlot?: HTMLElement | null;
  onOpen?: (id: string) => void;
  /** Called after a sub-page has been created, so the sidebar can refresh and the new page can open. */
  onSubCreated?: (child: Page) => void;
}

const SAVE_DELAY_MS = 800;

export default function PageEditor({ page, theme, onMeta, onReload, extra, subpages = [], statusSlot, onOpen, onSubCreated }: Props) {
  const editor = useCreateBlockNote({
    schema: pageSchema,
    // Pasted, dropped or chosen images are stored by the workspace and shown from its own address.
    uploadFile: async (file: File) => {
      const res = await fetch('/api/files', { method: 'POST', body: file, headers: { 'content-type': file.type || 'application/octet-stream' } });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'Could not upload the image');
      return out.url as string;
    },
  });
  // pages that appear as blocks in the text (the rest, if any, are listed under the text)
  const [inline, setInline] = useState<string[]>([]);
  const toMarkdown = useCallback(() => editor.blocksToMarkdownLossy(childPagesToLinks(editor.document as any[], (id) => pageRegistry.pages.get(id)) as any), [editor]);
  const [title, setTitle] = useState(page.title);
  const [icon, setIcon] = useState(page.icon);
  const [state, setState] = useState<SaveState>('saved');

  const baseUpdatedAt = useRef(page.updatedAt);
  const savedBody = useRef(page.body);
  const loaded = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const blocked = useRef(false); // true after a conflict: never overwrite someone else's change
  const latest = useRef({ title: page.title, icon: page.icon });

  // Load the Markdown body into the editor once.
  useEffect(() => {
    const blocks = linkParagraphsToChildPages(editor.tryParseMarkdownToBlocks(page.body) as any[]) as any[];
    editor.replaceBlocks(editor.document, blocks.length ? blocks : [{ type: 'paragraph' }]);
    setInline(childPageIds(editor.document as any[]));
    // Remember the editor's own normalised form so merely opening a page never triggers a save.
    savedBody.current = toMarkdown();
    loaded.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = useCallback(() => {
    if (blocked.current) return;
    // Read the editor now (not later): the editor may be torn down when the user switches pages.
    const body = toMarkdown();
    const snapshot = { title: latest.current.title, icon: latest.current.icon };
    queue.current = queue.current.then(async () => {
      if (blocked.current) return;
      const patch: Record<string, string> = { title: snapshot.title, icon: snapshot.icon };
      if (body !== savedBody.current) patch.body = body;
      setState('saving');
      const res = await api.update(page.id, { ...patch, baseUpdatedAt: baseUpdatedAt.current }).catch(() => null);
      if (!res) {
        setState('error');
        return;
      }
      if (res.ok) {
        baseUpdatedAt.current = res.page.updatedAt;
        if (patch.body !== undefined) savedBody.current = body;
        onMeta(page.id, { updatedAt: res.page.updatedAt });
        setState('saved');
      } else if (res.conflict) {
        blocked.current = true;
        setState('conflict');
      } else {
        setState('error');
      }
    });
  }, [editor, page.id, onMeta, toMarkdown]);

  const schedule = useCallback(() => {
    if (!loaded.current || blocked.current) return;
    setInline(childPageIds(editor.document as any[]));
    setState('saving');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(save, SAVE_DELAY_MS);
  }, [save, editor]);

  // Save pending edits if the tab closes or the user switches page.
  useEffect(() => {
    const flush = () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
        save();
      }
    };
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, [save]);

  /** Make a page inside this one. With `inText`, also put a page block where the cursor is, like typing /page in Notion. */
  const createSub = async (inText: boolean) => {
    if (blocked.current) return;
    const child = await api.create({ parent: page.id, title: 'Untitled' });
    if (inText) {
      const here = editor.getTextCursorPosition().block;
      editor.insertBlocks([{ type: 'childPage', props: { pageId: child.id } } as any], here, 'after');
    }
    onSubCreated?.(child);
  };

  const slashItems = async (query: string) => {
    const defaults = getDefaultReactSlashMenuItems(editor);
    const item = {
      title: 'Page',
      subtext: 'Create a page inside this one',
      aliases: ['page', 'sub-page', 'subpage', 'new page', 'child'],
      group: 'Basic blocks',
      onItemClick: () => {
        void createSub(true);
      },
    };
    // put it first among the basic blocks, where people look for it
    const at = defaults.findIndex((d) => d.group === 'Basic blocks');
    const items = at < 0 ? [...defaults, item] : [...defaults.slice(0, at), item, ...defaults.slice(at)];
    return filterSuggestionItems(items, query);
  };

  // A link to another page in this workspace opens inside the app instead of reloading it.
  const followLinks = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest?.('a[href^="/p/"]');
    if (!a || !onOpen) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    const id = a.getAttribute('href')!.slice(3).split(/[/?#]/)[0];
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    onOpen(id);
  };

  const label: Record<SaveState, string> = {
    saved: 'Saved',
    saving: 'Saving…',
    error: 'Could not save. Retrying on your next edit.',
    conflict: 'Changed elsewhere',
  };

  return (
    <div className={pageShell}>
      {statusSlot &&
        createPortal(
          <span className={cn('text-xs whitespace-nowrap text-muted-foreground', (state === 'error' || state === 'conflict') && 'text-destructive')} aria-live="polite">
            {label[state]}
          </span>,
          statusSlot,
        )}
      {state === 'conflict' && (
        <Banner action={<Button size="sm" variant="outline" onClick={onReload}>Load latest</Button>}>
          This page was changed on another device or by someone else, so saving is paused to protect their changes.
        </Banner>
      )}
      <PageHeading
        icon={icon}
        iconLabel="Page icon"
        onIcon={(v) => {
          setIcon(v);
          latest.current.icon = v;
          onMeta(page.id, { icon: v });
          schedule();
        }}
        title={title}
        titleLabel="Page title"
        placeholder="Untitled"
        onTitle={(v) => {
          setTitle(v);
          latest.current.title = v;
          onMeta(page.id, { title: v || 'Untitled' });
          schedule();
        }}
        onEnter={() => editor.focus()}
        className={extra ? 'mb-3' : 'mb-4'}
      />
      {extra}
      <div onClickCapture={followLinks}>
        <BlockNoteView editor={editor} theme={theme} onChange={schedule} slashMenu={false}>
          <SuggestionMenuController triggerCharacter="/" getItems={slashItems} />
        </BlockNoteView>
      </div>

      {subpages.some((c) => !inline.includes(c.id)) && (
        <section aria-label="Pages inside this page" className="mt-10 border-t pt-3">
          <h2 className="mb-1 px-0.5 text-xs font-medium text-muted-foreground">Pages inside this page</h2>
          <ul className="-mx-2">
            {subpages
              .filter((c) => !inline.includes(c.id))
              .map((c) => (
                <li key={c.id}>
                  <Button variant="ghost" size="sm" className="w-full justify-start px-2 font-normal" onClick={() => onOpen?.(c.id)}>
                    {c.icon ? <span aria-hidden>{c.icon}</span> : c.kind === 'database' ? <Table2Icon className="text-muted-foreground" /> : <FileTextIcon className="text-muted-foreground" />}
                    <span className="truncate underline decoration-border underline-offset-4">{c.title || 'Untitled'}</span>
                  </Button>
                </li>
              ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export { pageShell, Banner };
