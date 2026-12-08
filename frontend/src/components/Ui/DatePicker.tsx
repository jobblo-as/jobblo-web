import { useState } from 'react';
import { Popover } from 'radix-ui';
import { nb } from 'date-fns/locale';
import { CalendarDays, X } from 'lucide-react';
import { Calendar } from './calendar';

/** "2026-11-26" as a local date (no time-zone shift), or undefined. */
function parseDay(value?: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined;
}

/** A local date as "YYYY-MM-DD", the value the form already stores. */
function dayValue(date?: Date) {
  if (!date) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * shadcn date picker (Popover + Calendar, bokmål) for an optional day. Value in and out is
 * "YYYY-MM-DD" ('' when empty), the same as the native date input it replaces.
 */
export function DatePicker({
  id,
  value,
  onChange,
  min,
  placeholder = 'Velg dato',
  invalid = false,
  label,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** First day that can be picked, "YYYY-MM-DD". */
  min?: string;
  placeholder?: string;
  invalid?: boolean;
  /** Accessible name of the button. */
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = parseDay(value);
  const first = parseDay(min);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          id={id}
          type="button"
          aria-label={label}
          aria-invalid={invalid || undefined}
          className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border bg-white px-4 py-3 text-left text-sm outline-none transition-all md:px-6 md:py-4 md:text-base ${
            invalid
              ? 'border-red-500 focus:ring-4 focus:ring-red-500/5'
              : 'border-gray-200 focus:border-[#2D7A4D] focus:ring-4 focus:ring-[#2D7A4D]/5'
          }`}
        >
          <span className={selected ? 'text-[#0B0B0B]' : 'text-gray-400'}>
            {selected
              ? selected.toLocaleDateString('nb-NO', {
                  weekday: 'short',
                  day: 'numeric',
                  month: 'long',
                  year: 'numeric',
                })
              : placeholder}
          </span>
          <CalendarDays size={18} className="shrink-0 text-gray-500" aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 rounded-xl border border-[#E6E7E1] bg-white p-2 shadow-lg"
          data-testid={`${id}-calendar`}
        >
          <Calendar
            mode="single"
            locale={nb}
            selected={selected}
            defaultMonth={selected ?? first}
            disabled={first ? { before: first } : undefined}
            onSelect={(date) => {
              onChange(dayValue(date));
              setOpen(false);
            }}
          />
          {value && (
            <button
              type="button"
              onClick={() => {
                onChange('');
                setOpen(false);
              }}
              className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-md py-2 text-sm font-medium text-gray-600 hover:bg-gray-50"
            >
              <X size={14} /> Fjern dato
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
