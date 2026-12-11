import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { PlusIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { dayIso, dayNumber, isoDate, timelineRange, timelineSpan, TIMELINE_ZOOMS, type Row, type TimelineZoom } from '../lib/dbschema';
import type { ViewProps } from './DbViews';

/** How wide one day is at each zoom. */
const DAY_W: Record<TimelineZoom, number> = { week: 44, month: 16, quarter: 5 };
const ZOOM_LABEL: Record<TimelineZoom, string> = { week: 'Week', month: 'Month', quarter: 'Quarter' };
/** The name column; the overlay below uses the same widths. */
const NAME_COL = 'w-32 md:w-56';
const NAME_OFFSET = 'left-32 md:left-56';

type DragMode = 'move' | 'start' | 'end';
interface Drag {
  id: string;
  mode: DragMode;
  x0: number;
  orig: { start: number; end: number };
  delta: number;
  moved: boolean;
}

function todayNumber(): number {
  const d = new Date();
  return dayNumber(isoDate(d.getFullYear(), d.getMonth(), d.getDate()));
}
/** 0 = Sunday. Day 0 (1970-01-01) was a Thursday. */
const weekday = (n: number) => (((n + 4) % 7) + 7) % 7;

/**
 * A Gantt-style timeline: each row is a bar from its start date to its end date.
 * Drag a bar to move it, drag its edges to change the start or end, click it to open the row.
 * Rows without dates are listed too; click their lane to put them on the timeline.
 */
export default function TimelineView(p: ViewProps) {
  const startDef = p.schema.find((d) => d.id === p.view.dateProp && d.type === 'date');
  const endDef = p.schema.find((d) => d.id === p.view.endProp && d.type === 'date' && d.id !== startDef?.id);
  const colorDef = p.schema.find((d) => d.id === p.view.groupBy && d.type === 'select');
  const zoom = p.view.zoom ?? 'month';
  const dw = DAY_W[zoom];
  const today = todayNumber();
  const scroller = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;

  const spans = useMemo(() => new Map(p.rows.map((r) => [r.id, timelineSpan(r, startDef?.id, endDef?.id)])), [p.rows, startDef?.id, endDef?.id]);
  const range = useMemo(() => timelineRange([...spans.values()].filter((s) => s !== null), today), [spans, today]);
  const days = range.to - range.from + 1;
  const width = days * dw;

  const scrollToDay = (n: number, smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ left: Math.max(0, (n - range.from) * dw - el.clientWidth / 3), behavior: smooth ? 'smooth' : 'auto' });
  };
  // Open on today, and keep today in view when the zoom changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => scrollToDay(today), [zoom]);

  // While dragging, follow the pointer anywhere on the page; save once on release.
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.x0;
      setDrag({ ...d, delta: Math.round(dx / dw), moved: d.moved || Math.abs(dx) > 3 });
    };
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      if (!d.moved) {
        if (d.mode === 'move') p.onOpen(d.id);
        return;
      }
      if (d.delta === 0 || !startDef) return;
      const { start, end } = moved(d);
      const patch: Record<string, string> = {};
      if (d.mode !== 'end') patch[startDef.id] = dayIso(start);
      if (endDef && d.mode !== 'start') patch[endDef.id] = dayIso(end);
      p.onProps(d.id, patch);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    // only re-subscribe when a drag starts or ends
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag === null, dw]);

  if (!startDef) return <div className="px-1 py-4 text-sm text-muted-foreground">Add a Date property to show a timeline.</div>;

  const startDrag = (e: React.PointerEvent, r: Row, mode: DragMode) => {
    const span = spans.get(r.id);
    if (!span || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setDrag({ id: r.id, mode, x0: e.clientX, orig: span, delta: 0, moved: false });
  };

  /** Put an undated row on the timeline at the day that was clicked. */
  const schedule = (e: React.MouseEvent<HTMLDivElement>, r: Row) => {
    const day = range.from + Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / dw);
    const patch: Record<string, string> = { [startDef.id]: dayIso(day) };
    if (endDef) patch[endDef.id] = dayIso(day + (zoom === 'week' ? 0 : zoom === 'month' ? 2 : 6));
    p.onProps(r.id, patch);
  };

  const months = monthMarks(range.from, range.to);
  /** Where the bar being dragged would land, to highlight those dates in the header and the grid. */
  const target = drag?.moved ? moved(drag) : null;
  const weekendShade: CSSProperties =
    zoom === 'quarter'
      ? {}
      : {
          backgroundImage: `repeating-linear-gradient(90deg, transparent 0 ${5 * dw}px, var(--timeline-weekend) ${5 * dw}px ${7 * dw}px)`,
          backgroundPositionX: -((weekday(range.from) + 6) % 7) * dw,
        };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => scrollToDay(today, true)}>
          Today
        </Button>
        <Tabs value={zoom} onValueChange={(z) => p.onView({ zoom: z as TimelineZoom })} className="ml-auto">
          <TabsList aria-label="Zoom">
            {TIMELINE_ZOOMS.map((z) => (
              <TabsTrigger key={z} value={z}>
                {ZOOM_LABEL[z]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div ref={scroller} className={cn('relative overflow-x-auto rounded-lg border [--name-w:8rem] [--timeline-weekend:color-mix(in_oklch,var(--color-muted)_55%,transparent)] md:[--name-w:14rem]', drag?.moved && 'cursor-grabbing select-none')}>
        <div className="relative" style={{ width: `calc(var(--name-w) + ${width}px)` }}>
          {/* header: months, then days or week starts */}
          <div className="sticky top-0 z-20 flex border-b bg-background">
            <div className={cn(NAME_COL, 'sticky left-0 z-10 flex flex-none items-end border-r bg-background px-2 pb-1 text-xs text-muted-foreground')}>{p.rows.length} items</div>
            <div className="relative h-11 flex-none" style={{ width }}>
              {target && (
                <div
                  aria-hidden
                  className="absolute inset-y-0 border-x border-primary/60 bg-primary/15"
                  style={{ left: (target.start - range.from) * dw, width: (target.end - target.start + 1) * dw }}
                />
              )}
              {months.map((m) => (
                <div key={m.day} className="absolute top-0 h-full border-l px-1.5 pt-1 text-xs font-medium whitespace-nowrap" style={{ left: (m.day - range.from) * dw }}>
                  {m.label}
                </div>
              ))}
              {zoom !== 'quarter' &&
                Array.from({ length: days }, (_, i) => range.from + i)
                  .filter((n) => {
                    if (zoom === 'week') return true;
                    const edge = target && (n === target.start || n === target.end);
                    const crowded = target && (Math.abs(n - target.start) <= 2 || Math.abs(n - target.end) <= 2);
                    // week starts, plus the dragged bar's own start and end (hiding week starts right next to them)
                    return edge || (weekday(n) === 1 && !crowded);
                  })
                  .map((n) => (
                    <div
                      key={n}
                      className={cn(
                        'absolute bottom-1 text-center text-[10px] text-muted-foreground',
                        n === today && 'font-semibold text-primary',
                        target && (n === target.start || n === target.end) && 'font-semibold text-foreground',
                      )}
                      style={{ left: (n - range.from) * dw, width: zoom === 'week' ? dw : undefined }}
                    >
                      {Number(dayIso(n).slice(8))}
                    </div>
                  ))}
            </div>
          </div>

          {p.rows.map((r) => {
            const span = spans.get(r.id);
            const shown = span && drag?.id === r.id && drag.moved ? moved(drag) : span;
            const opt = colorDef ? colorDef.options?.find((o) => o.id === r.props[colorDef.id]) : undefined;
            const left = shown ? (shown.start - range.from) * dw : 0;
            const barW = shown ? (shown.end - shown.start + 1) * dw : 0;
            const label = r.title || 'Untitled';
            const inside = barW >= 72;
            return (
              <div key={r.id} className="group/row flex border-b last:border-b-0">
                <div className={cn(NAME_COL, 'sticky left-0 z-10 flex h-9 flex-none items-center border-r bg-background px-1')}>
                  <Button variant="ghost" size="sm" className="w-full min-w-0 justify-start px-1.5 font-normal" onClick={() => p.onOpen(r.id)}>
                    <span className="truncate">{label}</span>
                  </Button>
                </div>
                <div
                  className={cn('relative h-9 flex-none', !shown && 'cursor-copy')}
                  style={{ width, ...weekendShade }}
                  onClick={shown ? undefined : (e) => schedule(e, r)}
                  title={shown ? undefined : 'Click to put this on the timeline'}
                >
                  {shown ? (
                    <>
                      <Tooltip
                        open={(drag?.id === r.id && drag.moved) || (hoverId === r.id && !drag)}
                        onOpenChange={(o) => setHoverId(o ? r.id : null)}
                      >
                      <TooltipTrigger asChild>
                      <button
                        type="button"
                        className={cn(
                          'absolute top-1.5 flex h-6 touch-none items-center overflow-hidden rounded-md border text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                          opt ? `c-${opt.color} border-transparent` : 'border-border bg-card text-card-foreground shadow-xs',
                          drag?.id === r.id ? 'cursor-grabbing shadow-md' : 'cursor-grab',
                        )}
                        style={{ left, width: Math.max(barW, 6) }}
                        aria-label={`${label}: ${fmtRange(shown)}. Drag to move, or press Enter to open.`}
                        onPointerDown={(e) => startDrag(e, r, 'move')}
                        onClick={(e) => {
                          // pointer clicks are handled on release (so a drag doesn't also open the row); this is for the keyboard
                          if (e.detail === 0) p.onOpen(r.id);
                        }}
                      >
                        {endDef && (
                          <span aria-hidden className="absolute inset-y-0 left-0 w-2 cursor-ew-resize" onPointerDown={(e) => startDrag(e, r, 'start')} />
                        )}
                        {inside && <span className="truncate px-2 font-medium">{label}</span>}
                        {endDef && (
                          <span aria-hidden className="absolute inset-y-0 right-0 w-2 cursor-ew-resize" onPointerDown={(e) => startDrag(e, r, 'end')} />
                        )}
                      </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={6} className="flex-col items-start gap-0.5 px-2.5 py-1.5">
                        <span className="max-w-60 truncate font-medium">{label}</span>
                        <DateLine span={shown} editing={drag?.id === r.id && drag.moved ? drag.mode : null} hasEnd={!!endDef} />
                      </TooltipContent>
                      </Tooltip>
                      {!inside && (
                        <span className="pointer-events-none absolute top-0 flex h-9 items-center text-xs whitespace-nowrap text-muted-foreground" style={{ left: left + Math.max(barW, 6) + 6 }}>
                          {label}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="pointer-events-none sticky left-[calc(var(--name-w)+0.5rem)] flex h-9 w-max items-center px-2 text-xs text-muted-foreground/70 opacity-0 group-hover/row:opacity-100 max-md:opacity-100">
                      No date · tap the timeline to schedule
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {p.rows.length === 0 && <div className="px-3 py-4 text-sm text-muted-foreground">No rows to show.</div>}

          {/* today */}
          <div className={cn('pointer-events-none absolute inset-y-0 right-0 z-0', NAME_OFFSET)} aria-hidden>
            <div className="absolute inset-y-0 w-px bg-primary/70" style={{ left: (today - range.from) * dw + dw / 2 }} />
            {target && (
              <>
                <div className="absolute inset-y-0 border-l border-dashed border-primary/60" style={{ left: (target.start - range.from) * dw }} />
                <div className="absolute inset-y-0 border-l border-dashed border-primary/60" style={{ left: (target.end - range.from + 1) * dw }} />
              </>
            )}
          </div>
        </div>
      </div>

      <Button variant="ghost" size="sm" className="mt-1 justify-start self-start text-muted-foreground" onClick={() => p.onAdd({ props: { [startDef.id]: dayIso(today) } })}>
        <PlusIcon /> New
      </Button>
    </div>
  );
}

/** Where a dragged bar ends up. Edges can't cross: a bar is always at least one day long. */
function moved(d: Drag): { start: number; end: number } {
  const { start, end } = d.orig;
  if (d.mode === 'move') return { start: start + d.delta, end: end + d.delta };
  if (d.mode === 'start') return { start: Math.min(start + d.delta, end), end };
  return { start, end: Math.max(end + d.delta, start) };
}

/** The dates in a bar's tooltip. While an edge is dragged, the date being changed is emphasised. */
function DateLine({ span, editing, hasEnd }: { span: { start: number; end: number }; editing: DragMode | null; hasEnd: boolean }) {
  const days = span.end - span.start + 1;
  const thisYear = new Date().getFullYear();
  const f = (n: number) => {
    const d = new Date(n * 86_400_000);
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getUTCFullYear() !== thisYear ? 'numeric' : undefined, timeZone: 'UTC' });
  };
  const em = (on: boolean) => (on ? 'font-semibold underline underline-offset-2' : undefined);
  return (
    <span className="tabular-nums opacity-80">
      <span className={em(editing === 'start' || editing === 'move')}>{f(span.start)}</span>
      {days > 1 && (
        <>
          {' – '}
          <span className={em(editing === 'end' || editing === 'move')}>{f(span.end)}</span>
        </>
      )}
      {hasEnd && <> · {days === 1 ? '1 day' : `${days} days`}</>}
    </span>
  );
}

function fmtRange(s: { start: number; end: number }): string {
  const f = (n: number) => new Date(n * 86_400_000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return s.start === s.end ? f(s.start) : `${f(s.start)} – ${f(s.end)}`;
}

/** The first day of each month in the range (and the range's own first day), with a label. */
function monthMarks(from: number, to: number): { day: number; label: string }[] {
  const out: { day: number; label: string }[] = [];
  const d = new Date(from * 86_400_000);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth();
  for (;;) {
    const first = dayNumber(isoDate(y, m, 1));
    if (first > to) break;
    const day = Math.max(first, from);
    // skip a sliver of a month at the very start, its label would overlap the next one
    if (first >= from || dayNumber(isoDate(y, m + 1, 1)) - from > 10) {
      out.push({ day, label: new Date(Date.UTC(y, m, 1)).toLocaleDateString(undefined, { month: 'short', year: m === 0 || out.length === 0 ? 'numeric' : undefined, timeZone: 'UTC' }) });
    }
    m++;
    if (m > 11) {
      m = 0;
      y++;
    }
  }
  return out;
}
