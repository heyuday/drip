const s = { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } as const;
export const IconX = ({ size = 26 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><path d="M6 6l12 12M18 6L6 18" /></svg>);
export const IconHeart = ({ size = 28, filled = false }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" {...s} fill={filled ? 'currentColor' : 'none'}>
    <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />
  </svg>);
export const IconBag = ({ size = 22 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><path d="M5 8h14l-1 12H6L5 8z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></svg>);
export const IconStack = ({ size = 24 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><rect x="5" y="3" width="14" height="18" rx="3" /><path d="M2.5 7v10M21.5 7v10" /></svg>);
export const IconUser = ({ size = 24 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></svg>);
export const IconLock = ({ size = 16 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>);
export const IconArrow = ({ size = 16 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><path d="M7 17L17 7M9 7h8v8" /></svg>);
export const IconBack = ({ size = 22 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><path d="M15 6l-6 6 6 6" /></svg>);
export const IconUndo = ({ size = 22 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></svg>);
export const IconDownload = ({ size = 18 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>);
export const IconShare = ({ size = 18 }) => (<svg width={size} height={size} viewBox="0 0 24 24" {...s}><path d="M12 15V4M8 8l4-4 4 4" /><path d="M6 12v7a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-7" /></svg>);
