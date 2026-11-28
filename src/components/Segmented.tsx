"use client";

/** UISegmentedControl: sliding thumb on a filled track. */
export function Segmented<T extends string>({ value, onChange, options, className = "", size = "md" }: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  className?: string;
  size?: "md" | "lg";
}) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  const h = size === "lg" ? "h-[40px]" : "h-8";
  return (
    <div role="tablist" className={`relative grid rounded-[9px] bg-fill p-[2px] ${h} ${className}`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      <span aria-hidden
        className="absolute inset-y-[2px] left-[2px] rounded-[7px] bg-[var(--seg-thumb)] shadow-[0_3px_8px_rgba(0,0,0,0.12),0_3px_1px_rgba(0,0,0,0.04)] transition-transform duration-300 ease-[var(--ease-ios)]"
        style={{ width: `calc((100% - 4px) / ${options.length})`, transform: `translateX(${idx * 100}%)` }} />
      {options.map((o, i) => (
        <button key={o.value} role="tab" aria-selected={i === idx} type="button" onClick={() => onChange(o.value)}
          className={`relative z-[1] rounded-[7px] text-[13px] tracking-[-0.08px] transition-[font-weight] ${i === idx ? "font-semibold" : "font-medium text-label"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
