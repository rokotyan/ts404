// Lucide icons. See LICENSE.lucide for the ISC and Feather notices.
const speaker = 'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z';
const icons = {
  'add-track': <path d="M16 5H3 M11 12H3 M16 19H3 M18 9v6 M21 12h-6" />,
  volume: <path d={speaker + ' M16 9a5 5 0 0 1 0 6 M19.364 18.364a9 9 0 0 0 0-12.728'} />,
  muted: <path d={speaker + ' M16.5 14.5l5-5 M16.5 9.5l5 5'} />,
  'shift-left': <path d="m12 19-7-7 7-7 M19 12H5" />,
  'shift-right': <path d="M5 12h14 m-7-7 7 7-7 7" />,
  'pitch-down': <path d="m6 9 6 6 6-6" />,
  'pitch-up': <path d="m18 15-6-6-6 6" />,
  randomize: (
    <>
      <rect width="12" height="12" x="2" y="10" rx="2" />
      <path d="m17.92 14 3.5-3.5a2.24 2.24 0 0 0 0-3l-5-4.92a2.24 2.24 0 0 0-3 0L10 6M6 18h.01M10 14h.01M15 6h.01M18 9h.01" />
    </>
  ),
  keyboard: (
    <>
      <rect width="20" height="16" x="2" y="4" rx="2" />
      <path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10" />
    </>
  ),
};

export default function StepIcon({ name }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {icons[name]}
    </svg>
  );
}
