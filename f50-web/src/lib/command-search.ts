export function rankCommandMatches<T>(
  items: readonly T[],
  query: string,
  label: (item: T) => string,
  searchableText: (item: T) => string,
) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return items;

  const terms = normalized.split(/\s+/);
  const rank = (item: T) => {
    const name = label(item).toLowerCase();
    if (name.startsWith(normalized)) return 0;
    return name.includes(normalized) ? 1 : 2;
  };

  return items
    .filter((item) => {
      const text = searchableText(item).toLowerCase();
      return terms.every((term) => text.includes(term));
    })
    .sort((a, b) => rank(a) - rank(b));
}
