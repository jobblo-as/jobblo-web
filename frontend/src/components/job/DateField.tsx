import { useState } from 'react';
import { Popover } from 'radix-ui';
import { nb } from 'date-fns/locale';
import { CalendarDays } from 'lucide-react';
import { Calendar } from '../Ui/calendar';
import { fromIsoDay, isoDay } from '../../utils/localDay';

const FIELD =
  'w-full rounded-xl border border-gray-200 px-4 py-3 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-[#2F7E47] focus:border-transparent';
const LABEL = 'block text-sm font-medium text-gray-700 mb-1.5';

/**
 * A date as YYYY-MM-DD, picked in the site's calendar (shadcn) in a popover that also works
 * inside a modal. `from`/`to` limit the days that can be picked.
 */
export function DateField({
  label,
  value,
  onChange,
  from,
  to,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  from: Date;
  to: Date;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <span className={LABEL}>{label}</span>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label={label}
            className={`${FIELD} flex items-center justify-between text-left`}
          >
            <span className={value ? '' : 'text-gray-400'}>
              {value ? fromIsoDay(value).toLocaleDateString('nb-NO') : 'Velg dato'}
            </span>
            <CalendarDays size={16} className="text-gray-400" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={6}
            collisionPadding={12}
            className="z-10001 rounded-lg border bg-white p-2 shadow-md"
          >
            <Calendar
              mode="single"
              locale={nb}
              selected={value ? fromIsoDay(value) : undefined}
              defaultMonth={value ? fromIsoDay(value) : from}
              disabled={{ before: from, after: to }}
              onSelect={(date) => {
                if (date) onChange(isoDay(date));
                setOpen(false);
              }}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
