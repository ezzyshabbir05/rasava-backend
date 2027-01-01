import { cn } from '@/lib/utils';

export const DIETARY_COLORS = {
  veg: '#16a34a',
  'non-veg': '#b91c1c',
  egg: '#d97706',
} as const;

export function normalizeDietaryType(raw?: string | null): 'veg' | 'non-veg' | 'egg' {
  const norm = (raw ?? '').trim().toLowerCase().replaceAll('_', '-');
  if (norm === 'non-veg' || norm === 'nonveg' || norm === 'nv') return 'non-veg';
  if (norm === 'egg' || norm === 'eggetarian') return 'egg';
  return 'veg';
}

export function DietaryIcon({
  type,
  className,
}: {
  type?: string | null;
  className?: string;
}) {
  const norm = normalizeDietaryType(type);
  const color = DIETARY_COLORS[norm];
  const label =
    norm === 'non-veg' ? 'Non-Vegetarian' : norm === 'egg' ? 'Contains Egg' : 'Vegetarian';

  return (
    <svg
      viewBox="0 0 24 24"
      shapeRendering="geometricPrecision"
      role="img"
      aria-label={label}
      className={cn('size-4 shrink-0', className)}
    >
      <title>{label}</title>
      <rect
        x="2"
        y="2"
        width="20"
        height="20"
        rx="3.5"
        ry="3.5"
        fill="none"
        stroke={color}
        strokeWidth="2"
      />
      {norm === 'non-veg' ? (
        <polygon
          points="12,6.5 17.5,17.5 6.5,17.5"
          fill={color}
          stroke={color}
          strokeWidth="0.8"
          strokeLinejoin="round"
        />
      ) : norm === 'egg' ? (
        <path
          d="M12 6.2C9.4 6.2 7.8 9.8 7.8 13.4C7.8 16.2 9.6 18 12 18C14.4 18 16.2 16.2 16.2 13.4C16.2 9.8 14.6 6.2 12 6.2Z"
          fill={color}
        />
      ) : (
        <circle cx="12" cy="12" r="5.5" fill={color} />
      )}
    </svg>
  );
}
