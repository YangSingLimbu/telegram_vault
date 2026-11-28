// Line icons drawn to match SF Symbols proportions (rounded caps, 1.75 stroke).
const paths = {
  plus: <path d="M12 5v14M5 12h14" />,
  chevronLeft: <path d="M14.5 5.5L8 12l6.5 6.5" />,
  chevronRight: <path d="M9.5 5.5L16 12l-6.5 6.5" />,
  chevronDown: <path d="M6 9.5l6 6 6-6" />,
  xmark: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  play: <path d="M8 5.8v12.4c0 .8.9 1.3 1.6.8l9.4-6.2a1 1 0 0 0 0-1.6L9.6 5c-.7-.5-1.6 0-1.6.8z" fill="currentColor" stroke="none" />,
  download: <><path d="M12 3.5v11.5M7.5 10.5L12 15l4.5-4.5" /><path d="M5 15.5v2.5A2 2 0 0 0 7 20h10a2 2 0 0 0 2-2v-2.5" /></>,
  trash: <><path d="M4.5 6.5h15M9.5 6.5V4.8c0-.7.6-1.3 1.3-1.3h2.4c.7 0 1.3.6 1.3 1.3v1.7" /><path d="M6.5 6.5l.8 12.2A1.5 1.5 0 0 0 8.8 20h6.4a1.5 1.5 0 0 0 1.5-1.3l.8-12.2M10 10.5v6M14 10.5v6" /></>,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.5M12 7.8v.1" /></>,
  check: <path d="M5.5 12.5l4 4 9-9" />,
  checkCircle: <><circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none" /><path d="M7.8 12.3l2.9 2.9 5.5-5.6" stroke="#fff" strokeWidth="2" /></>,
  photo: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="M4 17l4.5-4.2 3.3 3 3-2.6L20 18" /></>,
  photoStack: <><rect x="6.5" y="7.5" width="14" height="12" rx="2.2" /><path d="M4 15.5V6.7A2.2 2.2 0 0 1 6.2 4.5h10.3" /><path d="M7 17.5l3.6-3.3 2.6 2.4 2.4-2.1 4.4 3.8" /></>,
  video: <><rect x="3" y="6" width="13" height="12" rx="2.5" /><path d="M16 10.5l5-3v9l-5-3" /></>,
  person: <><circle cx="12" cy="8.5" r="3.8" /><path d="M4.8 19.5a7.2 7.2 0 0 1 14.4 0" /></>,
  cloud: <path d="M7.5 18.5h9.8a3.7 3.7 0 0 0 .5-7.4 5.8 5.8 0 0 0-11.3 1.2A3.1 3.1 0 0 0 7.5 18.5z" />,
  exclamation: <><path d="M12 7.5v6M12 16.6v.1" /><circle cx="12" cy="12" r="8.5" /></>,
  arrowUp: <><path d="M12 19.5V5M6.5 10.5L12 5l5.5 5.5" /></>,
  eye: <><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
  eyeSlash: <><path d="M4 4l16 16M10 6.1a9 9 0 0 1 2-.2c6 0 9.5 6.1 9.5 6.1a16 16 0 0 1-2.7 3.4M6.5 7.6A15.5 15.5 0 0 0 2.5 12s3.5 6.1 9.5 6.1a9 9 0 0 0 4.3-1.1" /><path d="M9.9 10a2.8 2.8 0 0 0 4 4" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /></>,
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 24, className = "", strokeWidth = 1.75 }: {
  name: IconName; size?: number; className?: string; strokeWidth?: number;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      {paths[name]}
    </svg>
  );
}
