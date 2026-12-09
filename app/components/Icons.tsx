// The one icon set of the app. The line icons are drawn in 24 x 24 boxes, round caps, the colour of the surrounding text.
// Nothing on a screen types a character (a caret, an arrow, a tick, a cross) to stand in for an icon: it comes from here.
import type { ReactNode } from "react";

function Icon({ size, width = 1.6, children, className }: { size: number; width?: number; children: ReactNode; className?: string }) {
  return (
    <svg className={className ? `ico ${className}` : "ico"} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>
  );
}
type P = { size?: number; className?: string };

export const ChevronDown = ({ size = 14, className }: P) => <Icon size={size} width={2} className={className}><path d="m6 9 6 6 6-6" /></Icon>;
export const ChevronRight = ({ size = 14, className }: P) => <Icon size={size} width={2} className={className}><path d="m9 6 6 6-6 6" /></Icon>;
export const ArrowRight = ({ size = 15, className }: P) => <Icon size={size} className={className}><path d="M5 12h14" /><path d="m13 5 7 7-7 7" /></Icon>;
export const ArrowLeft = ({ size = 15, className }: P) => <Icon size={size} className={className}><path d="M19 12H5" /><path d="m11 5-7 7 7 7" /></Icon>;
/** The flip control: two vertical arrows. */
export const SwapIcon = ({ size = 16, className }: P) => <Icon size={size} width={1.8} className={className}><path d="M7 4v16" /><path d="m3 8 4-4 4 4" /><path d="M17 20V4" /><path d="m21 16-4 4-4-4" /></Icon>;
export const SearchIcon = ({ size = 15, className }: P) => <Icon size={size} width={1.8} className={className}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Icon>;
export const CloseIcon = ({ size = 14, className }: P) => <Icon size={size} width={2} className={className}><path d="M6 6l12 12" /><path d="M18 6 6 18" /></Icon>;
export const CopyIcon = ({ size = 15, className }: P) => <Icon size={size} className={className}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></Icon>;
/** An address or link that opens outside the app. */
export const OutIcon = ({ size = 13, className }: P) => <Icon size={size} className={className}><path d="M14 4h6v6" /><path d="M20 4 10 14" /><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" /></Icon>;
export const ChangeIcon = ({ size = 15, className }: P) => <Icon size={size} className={className}><path d="M4 7h13l-3-3" /><path d="M20 17H7l3 3" /></Icon>;
export const DisconnectIcon = ({ size = 15, className }: P) => <Icon size={size} className={className}><path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4" /><path d="m10 17-5-5 5-5" /><path d="M5 12h11" /></Icon>;
export const WalletIcon = ({ size = 15, className }: P) => <Icon size={size} className={className}><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M16 12h2" /><path d="M3 9h14a2 2 0 0 0 2-2V6" /></Icon>;
export const ClockIcon = ({ size = 15, className }: P) => <Icon size={size} className={className}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Icon>;
// From the Rome app's primitives (check, alert, menu, refresh and the Icon settings).
export const CheckIcon = ({ size = 14, className }: P) => <Icon size={size} width={2} className={className}><path d="M20 6 9 17l-5-5" /></Icon>;
export const AlertIcon = ({ size = 15, className }: P) => <Icon size={size} className={className}><path d="M12 9v4M12 17h.01" /><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /></Icon>;
export const InfoIcon = ({ size = 15, className }: P) => <Icon size={size} className={className}><circle cx="12" cy="12" r="9" /><path d="M12 8v.01M11 12h1v5h1" /></Icon>;
export const MenuIcon = ({ size = 18, className }: P) => <Icon size={size} width={1.8} className={className}><path d="M3 6h18M3 12h18M3 18h18" /></Icon>;
export const SettingsIcon = ({ size = 15, className }: P) => <Icon size={size} className={className}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06A1.65 1.65 0 004.6 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 009 4.6a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0019.4 9c.14.34.22.71.22 1.09.01.38-.08.75-.22 1.09z" /></Icon>;

// The theme choice (sun, moon, monitor), shown by the Light, System and Dark buttons.
export const SunIcon = ({ size = 13, className }: P) => <Icon size={size} className={className}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" /></Icon>;
export const MoonIcon = ({ size = 13, className }: P) => <Icon size={size} className={className}><path d="M21 12.79A9 9 0 1111.21 3a7 7 0 009.79 9.79z" /></Icon>;
export const MonitorIcon = ({ size = 13, className }: P) => <Icon size={size} className={className}><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></Icon>;
