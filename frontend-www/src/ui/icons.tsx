/** A small icon set drawn for this app: 16 px, stroked in currentColor, always beside a text label. */

type P = { className?: string };
const svg = (path: React.ReactNode) => ({ className }: P) => (
  <svg className={`icon${className ? ` ${className}` : ''}`} viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{path}</svg>
);

export const WindIcon = svg(<><path d="M2 6h8.5a2 2 0 1 0-2-2" /><path d="M2 9.5h11a2 2 0 1 1-2 2" /><path d="M2 13h5" /></>);
export const RainIcon = svg(<path d="M8 2.2C6 5 4.3 7.2 4.3 9.6a3.7 3.7 0 0 0 7.4 0C11.7 7.2 10 5 8 2.2Z" />);
export const SnowIcon = svg(<><path d="M8 1.8v12.4M2.6 4.9l10.8 6.2M2.6 11.1l10.8-6.2" /><path d="M6.4 2.9 8 4.3l1.6-1.4M6.4 13.1 8 11.7l1.6 1.4" /></>);
export const LoadIcon = svg(<><path d="M5.5 5.5a2.5 2.5 0 0 1 5 0" /><path d="M3.6 5.5h8.8l1.4 8H2.2Z" /></>);
export const ClockIcon = svg(<><circle cx="8" cy="8" r="6" /><path d="M8 4.6V8l2.3 1.5" /></>);
export const AlertIcon = svg(<><path d="M8 2.2 14.2 13H1.8Z" /><path d="M8 6.4v3" /><circle cx="8" cy="11.2" r="0.4" fill="currentColor" /></>);
export const RouteIcon = svg(<><circle cx="3.6" cy="12.4" r="1.6" /><circle cx="12.4" cy="3.6" r="1.6" /><path d="M5.2 12.4h4.6a2.3 2.3 0 0 0 0-4.6H6.2a2.3 2.3 0 0 1 0-4.6h4.6" /></>);
export const CheckIcon = svg(<><circle cx="8" cy="8" r="6" /><path d="m5.3 8.2 1.8 1.8 3.6-3.8" /></>);

export const FACTOR_ICONS = { wind: WindIcon, rain: RainIcon, snow: SnowIcon, load: LoadIcon } as const;
