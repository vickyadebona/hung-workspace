import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { SmilePlusIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import IconPicker from './IconPicker';

/*
 * One set of page margins for the whole app, modelled on Notion: a ~708px reading column on wide
 * screens, and a slim 20px gutter on phones so text gets the width.
 *
 * On md+ the gutter is 64px, which leaves room for the editor's drag handle to hang in the margin
 * (see `.bn-editor` in globals.css), so the title and the body text start on the same line.
 */
export const pageShell = 'mx-auto w-full max-w-[836px] px-5 pt-6 pb-32 sm:px-8 md:px-16 md:pt-12';
/** Databases and the calendar get more width, with the same gutters. */
export const wideShell = 'mx-auto w-full max-w-[1280px] px-4 pt-6 pb-32 sm:px-8 md:px-12 md:pt-10';

/** Title of a view that isn't a page (My tasks, Calendar). */
export function ViewTitle({ icon, title, description }: { icon: ReactNode; title: string; description?: string }) {
  return (
    <header className="mb-6">
      <div className="mb-2 text-muted-foreground [&_svg]:size-9" aria-hidden>
        {icon}
      </div>
      <h1 className="text-[1.875rem] leading-tight font-bold tracking-tight md:text-[2.5rem]">{title}</h1>
      {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
    </header>
  );
}

interface HeadingProps {
  icon: string;
  onIcon: (icon: string) => void;
  iconLabel: string;
  title: string;
  onTitle: (title: string) => void;
  placeholder: string;
  titleLabel: string;
  /** Pressing Enter in the title (e.g. to move into the page body). */
  onEnter?: () => void;
  className?: string;
}

/** The big icon and title at the top of a page or database, Notion style: icon above, title wraps. */
export function PageHeading({ icon, onIcon, iconLabel, title, onTitle, placeholder, titleLabel, onEnter, className }: HeadingProps) {
  return (
    <div className={cn('group/heading mb-2', className)}>
      {icon ? (
        <IconPicker
          className="-ml-1 mb-1 grid size-[4.25rem] place-items-center rounded-lg text-[3.25rem] leading-none outline-none hover:bg-muted focus-visible:bg-muted md:size-20 md:text-[4rem]"
          label={iconLabel}
          value={icon}
          onChange={onIcon}
        />
      ) : (
        <IconPicker label={iconLabel} value="" onChange={onIcon} asChild>
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 mb-1 text-muted-foreground opacity-100 transition-opacity group-focus-within/heading:opacity-100 group-hover/heading:opacity-100 md:opacity-0"
          >
            <SmilePlusIcon /> Add icon
          </Button>
        </IconPicker>
      )}
      <TitleInput value={title} onChange={onTitle} placeholder={placeholder} label={titleLabel} onEnter={onEnter} />
    </div>
  );
}

/** A title box that wraps onto more lines instead of cutting long titles off (a plain input does on phones). */
function TitleInput({ value, onChange, placeholder, label, onEnter }: { value: string; onChange: (v: string) => void; placeholder: string; label: string; onEnter?: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value]);
  return (
    <textarea
      ref={ref}
      rows={1}
      className="block w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[1.875rem] leading-tight font-bold tracking-tight text-foreground outline-none placeholder:text-muted-foreground/50 md:text-[2.5rem]"
      value={value}
      placeholder={placeholder}
      aria-label={label}
      onChange={(e) => onChange(e.target.value.replace(/\n/g, ' '))}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          onEnter?.();
        }
      }}
    />
  );
}

/** A yellow notice across the top of a page, with one action. */
export function Banner({ children, action }: { children: ReactNode; action: ReactNode }) {
  return (
    <Alert className="mb-4 border-transparent bg-warn text-warn-foreground has-data-[slot=alert-action]:pr-32">
      <AlertDescription className="text-warn-foreground">{children}</AlertDescription>
      <AlertAction>{action}</AlertAction>
    </Alert>
  );
}
