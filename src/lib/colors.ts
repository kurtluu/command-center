import type { AppConfig } from "./types.ts";

// Google Calendar's current event palette (what you see in the Calendar UI), by event colorId.
export const GCAL_COLORS: Record<string, { hex: string; name: string }> = {
  "1": { hex: "#7986CB", name: "Lavender" },
  "2": { hex: "#33B679", name: "Sage" },
  "3": { hex: "#8E24AA", name: "Grape" },
  "4": { hex: "#E67C73", name: "Flamingo" },
  "5": { hex: "#F6BF26", name: "Banana" },
  "6": { hex: "#F4511E", name: "Tangerine" },
  "7": { hex: "#039BE5", name: "Peacock" },
  "8": { hex: "#616161", name: "Graphite" },
  "9": { hex: "#3F51B5", name: "Blueberry" },
  "10": { hex: "#0B8043", name: "Basil" },
  "11": { hex: "#D50000", name: "Tomato" },
};

// Google's newer event colors. The Calendar API doesn't report these: an event in one of them comes back with
// no colorId, exactly like an event left on the calendar's own color. Config refers to them by name
// ("color": "eucalyptus"), and blocks with no colorId are drawn in their category's color.
// Hex values were read from the Calendar web UI in dark mode.
export const NAMED_COLORS: Record<string, { hex: string; name: string }> = {
  eucalyptus: { hex: "#429A8E", name: "Eucalyptus" },
  mango: { hex: "#DF963C", name: "Mango" },
};

export const FALLBACK_DEFAULT = "#A1887F";

function lookup(color: string) {
  return GCAL_COLORS[color] || NAMED_COLORS[color.toLowerCase()];
}

export function resolveColor(color: string | undefined | null, defaultHex: string): string {
  if (!color || color === "default") return defaultHex;
  if (color.startsWith("#")) return color;
  return lookup(color)?.hex || defaultHex;
}

/**
 * Color for a block on a timeline: the event's own colorId when the API reports one, otherwise its category's
 * color (then its group's). The API returns no colorId for Google's newer colors (Eucalyptus, Mango, ...), so the
 * category stands in for them. `key` is the config/event color key ("default" for the calendar's own color).
 */
export function makeBlockColor(config: AppConfig, defaultHex: string) {
  const catKey = new Map<string, string | null>();
  for (const c of config.categories) {
    const key = c.color || (c.group ? config.groups.find(g => g.id === c.group)?.color : undefined);
    catKey.set(c.id, key && key !== "default" ? key : null);
  }
  return (colorId: string | null, cat: string) => {
    const key = colorId || catKey.get(cat) || null;
    return { key: key || "default", hex: resolveColor(key, defaultHex) };
  };
}

/** Display name for a config/event color, or null for the calendar default and raw hex values. */
export function colorName(color: string | undefined | null): string | null {
  if (!color || color === "default" || color.startsWith("#")) return null;
  return lookup(color)?.name || null;
}
