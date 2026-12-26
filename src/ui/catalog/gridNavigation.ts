/** Computes the next kit id for vertical arrow navigation across grouped grids. */
export function stepGridVertical(
  groups: readonly (readonly [string, readonly { id: number }[]])[],
  selectedId: number | null,
  columns: number,
  direction: 'up' | 'down',
): number | null {
  let groupIndex = -1;
  let itemIndex = -1;
  for (let g = 0; g < groups.length; g += 1) {
    const idx = groups[g][1].findIndex((kit) => kit.id === selectedId);
    if (idx >= 0) {
      groupIndex = g;
      itemIndex = idx;
      break;
    }
  }
  if (groupIndex < 0) return groups[0]?.[1][0]?.id ?? null;

  const kits = groups[groupIndex][1];
  const col = itemIndex % columns;
  const row = Math.floor(itemIndex / columns);
  const lastRow = Math.floor((kits.length - 1) / columns);

  if (direction === 'down') {
    if (itemIndex + columns < kits.length) return kits[itemIndex + columns].id;
    if (row < lastRow) return kits[kits.length - 1].id;
    if (groupIndex + 1 < groups.length) {
      const nextKits = groups[groupIndex + 1][1];
      return nextKits[Math.min(col, nextKits.length - 1)]?.id ?? selectedId;
    }
    return selectedId;
  }

  if (itemIndex - columns >= 0) return kits[itemIndex - columns].id;
  if (groupIndex > 0) {
    const prevKits = groups[groupIndex - 1][1];
    const prevLastRowStart = Math.floor((prevKits.length - 1) / columns) * columns;
    return prevKits[Math.min(prevLastRowStart + col, prevKits.length - 1)]?.id ?? selectedId;
  }
  return selectedId;
}
