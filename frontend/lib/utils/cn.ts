/**
 * Conditional class names.
 *
 * Hand-rolled rather than pulling in clsx + tailwind-merge: the primitives here
 * are built so variants never emit conflicting utilities in the first place, so
 * there is nothing for a merge step to resolve. Two fewer dependencies in a
 * bundle that has to work with the network unplugged.
 */
export type ClassValue =
  | string
  | false
  | null
  | undefined
  | Record<string, boolean | null | undefined>;

export function cn(...values: ClassValue[]): string {
  const out: string[] = [];
  for (const value of values) {
    if (!value) continue;
    if (typeof value === 'string') {
      out.push(value);
      continue;
    }
    for (const [key, enabled] of Object.entries(value)) {
      if (enabled) out.push(key);
    }
  }
  return out.join(' ');
}
