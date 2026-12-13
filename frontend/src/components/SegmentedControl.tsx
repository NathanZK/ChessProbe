/** A single-choice filter: one option is always pressed. The one control for speed, side and time-control filters. */
export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  /** The group's accessible name, for example "Speed" or "Side". */
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex rounded-lg border border-outline-variant bg-surface-container-lowest p-0.5 text-caption">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
            value === option.value ? 'bg-surface-container text-primary ring-1 ring-inset ring-primary' : 'text-on-surface-variant hover:text-on-surface'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
