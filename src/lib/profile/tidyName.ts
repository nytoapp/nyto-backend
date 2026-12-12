/**
 * Normalise a name as typed: trim and collapse spaces, and capitalise each
 * word when it was typed all in lower case ("sai" → "Sai"). Names typed with
 * any capitals ("deVries", "McKay") keep the person's own casing.
 */
export function tidyName(raw: string): string {
  const words = raw.trim().split(/\s+/).filter(Boolean);
  const joined = words.join(" ");
  if (joined !== joined.toLowerCase()) return joined;
  return words.map((w) => w.charAt(0).toLocaleUpperCase("en-IN") + w.slice(1)).join(" ");
}
