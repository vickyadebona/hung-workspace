import { useState } from 'react';
import type { PropValue } from '../lib/dbschema';
import { api, type Page } from './api';
import { addOption } from './dbops';
import PropEditor from './PropEditor';
import { useCellCtx } from './cells';

interface Props {
  row: Page;
  db: Page;
  /** Kept for callers; the database is reached from the breadcrumb in the top bar. */
  onOpenDb?: () => void;
  onDb: (db: Page) => void;
}

/** The property panel shown at the top of a database row's page. */
export default function RowProps({ row, db, onDb }: Props) {
  const [values, setValues] = useState(row.props);
  const [dbState, setDbState] = useState(db);
  const [failed, setFailed] = useState(false);
  const schema = dbState.schema ?? [];
  const ctx = useCellCtx(db.id, dbState.schema, db.space);

  const change = async (propId: string, v: PropValue) => {
    setValues((p) => ({ ...p, [propId]: v }));
    const res = await api.update(row.id, { props: { [propId]: v } }).catch(() => null);
    setFailed(!res || !res.ok);
    if (res && res.ok && schema.find((d) => d.id === propId)?.type === 'relation') {
      const fresh = await api.get(row.id);
      if (fresh) setValues(fresh.props);
    }
  };

  const create = async (propId: string, name: string) => {
    const r = await addOption(dbState, propId, name);
    if (!r) return null;
    setDbState(r.db);
    onDb(r.db);
    return r.optionId;
  };

  return (
    <div className="mb-4 border-b pb-3">
      {schema.length > 0 && (
        <dl className="grid gap-0.5">
          {schema.map((d) => (
            <div key={d.id} className="grid min-h-8 grid-cols-[110px_1fr] items-center gap-2 md:grid-cols-[160px_1fr]">
              <dt className="truncate text-sm text-muted-foreground">{d.name}</dt>
              <dd className="min-w-0 max-w-md">
                <PropEditor def={d} value={values[d.id] ?? null} onChange={(v) => change(d.id, v)} onCreateOption={create} ctx={ctx} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {failed && (
        <div className="text-xs text-destructive" role="alert">
          Could not save a property. Check your connection and try again.
        </div>
      )}
    </div>
  );
}
