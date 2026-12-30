import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/Ui/select';
import { FIELD_LABEL, INPUT } from './styles';

export function NumberField({
  label,
  value,
  onChange,
  suffix,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  suffix?: string;
}) {
  return (
    <label className="block">
      <span className={FIELD_LABEL}>{label}</span>
      <span className="relative mt-1.5 block">
        <input
          inputMode="numeric"
          value={value}
          onChange={(event) => onChange(event.target.value.replace(/[^\d\s.,]/g, ''))}
          className={`${INPUT} ${suffix ? 'pr-12' : ''}`}
        />
        {suffix && (
          <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-[0.8125rem] text-[#9B9E96]">
            {suffix}
          </span>
        )}
      </span>
    </label>
  );
}

const NONE = '__none';

export function FilterSelect({
  value,
  onChange,
  options,
  emptyLabel,
  ariaLabel,
  className = '',
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  emptyLabel: string;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <Select value={value || NONE} onValueChange={(next) => onChange(next === NONE ? '' : next)}>
      <SelectTrigger
        aria-label={ariaLabel}
        className={`h-11 rounded-full border-[#E6E7E1] bg-white px-4 text-[0.875rem] font-medium text-[#0B0B0B] focus:ring-[#2E6641]/20 ${className}`}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="rounded-2xl">
        <SelectItem value={NONE}>{emptyLabel}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
