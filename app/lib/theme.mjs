// The Rome app's theme choice (Light, System, Dark), the same way the Rome app keeps it:
// the choice is remembered in localStorage, "system" follows the computer, and the page's root element carries the answer
// (data-theme and the dark class, as the Rome app sets them; data-rome-theme is the hook the DEX's own stylesheet reads).
// This only matters while the "theme" feature switch is on. With it off nothing here touches the page.

export const THEME_KEY = "rome-dex-theme";
// Set once the "theme" switch is known to be on, so the next page load can paint the right theme before the switch is fetched.
export const THEME_ON_KEY = "rome-dex-theme-on";
export const THEME_CHOICES = /** @type {const} */ (["light", "system", "dark"]);

/** The stored choice. Anything missing or unreadable is "system". Same JSON shape as the Rome app: {"state":{"preference":"dark"}}. */
export function parseChoice(raw) {
  try {
    const p = JSON.parse(raw ?? "null")?.state?.preference;
    return THEME_CHOICES.includes(p) ? p : "system";
  } catch { return "system"; }
}

/** The theme that shows: the choice, or what the computer prefers when the choice is "system". */
export const resolveTheme = (choice, osPrefersDark) => (choice === "system" ? (osPrefersDark ? "dark" : "light") : choice === "dark" ? "dark" : "light");

/** The text stored for a choice. */
export const serializeChoice = (choice) => JSON.stringify({ state: { preference: choice }, version: 0 });

/** Puts the resolved theme on the root element (the way the Rome app's theme code does). */
export function applyTheme(root, theme) {
  root.setAttribute("data-rome-theme", theme);
  root.setAttribute("data-theme", theme);
  root.classList.toggle("dark", theme === "dark");
  root.style.colorScheme = theme;
  setBrowserBarColour(root, theme === "dark" ? THEME_COLOUR.dark : THEME_COLOUR.light);
}

/** The phone browser bar colour: the page colour of each palette (theme.css --ground); OFF is the DEX's own, as set in app/app/layout.tsx. */
export const THEME_COLOUR = { light: "#F0EEE9", dark: "#0A0421", off: "#130117" };
function setBrowserBarColour(root, colour) {
  const meta = root.ownerDocument?.querySelector?.('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", colour);
}

/** Takes the theme off the root element again (the switch is off). */
export function clearTheme(root) {
  root.removeAttribute("data-rome-theme");
  root.removeAttribute("data-theme");
  root.classList.remove("dark");
  root.style.colorScheme = "";
  setBrowserBarColour(root, THEME_COLOUR.off);
}

/**
 * Runs in the page head before the first paint, like the Rome app's theme init script. It applies the remembered theme only when an earlier
 * visit saw the switch on, so with the switch off (and on a first visit) it does nothing. It must stay self-contained: it is written into the page as text.
 */
export const THEME_INIT = `(function(){try{
if(localStorage.getItem(${JSON.stringify(THEME_ON_KEY)})!=="1")return;
var p="system";try{var s=JSON.parse(localStorage.getItem(${JSON.stringify(THEME_KEY)})||"null");if(s&&s.state&&(s.state.preference==="light"||s.state.preference==="dark"||s.state.preference==="system"))p=s.state.preference}catch(e){}
var t=p==="system"?(window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):p;
var r=document.documentElement;r.setAttribute("data-rome-theme",t);r.setAttribute("data-theme",t);r.classList.toggle("dark",t==="dark");r.style.colorScheme=t;
}catch(e){}})();`;
