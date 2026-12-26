import { groupByteToCompositorBucket, rawGroupIdForBucket } from './groupSampling';

interface GroupNameEntry {
  readonly weapon: string;
  readonly groups: Readonly<Record<string, string>>;
}

interface GroupNameReference {
  readonly textures: Readonly<Record<string, GroupNameEntry>>;
}

let groupNameReference: GroupNameReference | null = null;

/** Load the larger curated stock-weapon reference only when the editor needs it. */
export async function loadGroupNameReference(): Promise<void> {
  groupNameReference ??= (await import('./groupNames.generated.json')).default;
}

// The community guide omits the War Paint preview item; these names cover its texture-atlas regions and paint cans.
const PAINTKIT_TOOL_GROUP_NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'models/items/paintkit_tool/p_paintkit_tool_groups_two': {
    16: 'Upper Display', 32: 'Lower Display', 192: 'Canvas Back Cross Brace', 208: 'Paint Can Bodies',
    224: 'Left Paint Can Cap', 240: 'Center Paint Can Cap', 255: 'Right Paint Can Cap',
  },
  'models/items/paintkit_tool/p_paintkit_tool_groups_three': {
    16: 'Upper Display', 32: 'Center Display', 48: 'Lower Display', 192: 'Canvas Back Cross Brace',
    208: 'Paint Can Bodies', 224: 'Left Paint Can Cap', 240: 'Center Paint Can Cap', 255: 'Right Paint Can Cap',
  },
  'models/items/paintkit_tool/p_paintkit_tool_groups_three_large': {
    16: 'Large Upper Display', 32: 'Center Display', 48: 'Lower Display', 192: 'Canvas Back Cross Brace',
    208: 'Paint Can Bodies', 224: 'Left Paint Can Cap', 240: 'Center Paint Can Cap', 255: 'Right Paint Can Cap',
  },
  'models/items/paintkit_tool/p_paintkit_tool_groups_four': {
    16: 'Bottom Display', 48: 'Top Display', 80: 'Middle Display', 255: 'Display Dividers',
    32: 'Left Paint Can Cap', 64: 'Center Paint Can Cap', 96: 'Right Paint Can Cap', 128: 'Paint Can Bodies', 192: 'Canvas Back Cross Brace',
  },
  'models/items/paintkit_tool/p_paintkit_tool_groups_four_02': {
    255: 'Top Display', 16: 'Upper-Middle Display', 48: 'Lower-Middle Display', 80: 'Bottom Display',
    32: 'Left Paint Can Cap', 64: 'Center Paint Can Cap', 96: 'Right Paint Can Cap', 128: 'Paint Can Bodies', 192: 'Canvas Back Cross Brace',
    208: 'Canvas Back Panel', 144: 'Left Paint Can Label', 160: 'Center Paint Can Label', 176: 'Right Paint Can Label',
  },
  'models/items/paintkit_tool/p_paintkit_tool_groups_four_equal': {
    16: 'Top Display', 48: 'Upper-Middle Display', 80: 'Lower-Middle Display', 255: 'Bottom Display',
    32: 'Left Paint Can Cap', 64: 'Center Paint Can Cap', 96: 'Right Paint Can Cap', 128: 'Paint Can Bodies', 192: 'Canvas Back Cross Brace',
    208: 'Canvas Back Panel', 144: 'Left Paint Can Label', 160: 'Center Paint Can Label', 176: 'Right Paint Can Label',
  },
  'models/items/paintkit_tool/p_paintkit_tool_groups_left': {
    48: 'Left Display Upper', 80: 'Left Display Center', 112: 'Left Display Lower',
    16: 'Right Display', 32: 'Left Paint Can Cap', 64: 'Center Paint Can Cap', 96: 'Right Paint Can Cap',
    128: 'Paint Can Bodies', 192: 'Canvas Back Cross Brace', 208: 'Canvas Back Panel', 255: 'Display Divider',
    144: 'Left Paint Can Label', 160: 'Center Paint Can Label', 176: 'Right Paint Can Label',
  },
};

/** The conventional Albedo parts of the stock War Paint preview item that no assigned id already covers. */
export function unassignedAlbedoGroupIds(groupsRef: string, assignedIds: readonly number[]): number[] {
  const normalized = normalizeGroupTextureReference(groupsRef);
  const groups = PAINTKIT_TOOL_GROUP_NAMES[normalized];
  if (!groups) return [];
  const defaults = normalized.endsWith('/p_paintkit_tool_groups_four')
    ? [144, 160, 176, 192, 255]
    : [144, 160, 176, 192];
  // A layer can own a part under any raw id in its bucket.
  const assigned = new Set(assignedIds.map(groupByteToCompositorBucket));
  return defaults.filter((groupId) => (
    groups[String(groupId)] !== undefined && !assigned.has(groupByteToCompositorBucket(groupId))
  ));
}

/** Compact chip label for a guide name. The guide keeps full wording for titles and assistive labels. */
export function formatGroupNameForDisplay(name: string): string {
  const maxLength = 42;
  const normalized = name.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;

  // Drop parenthetical notes (such as wear-map caveats); they are not part of a part's identity.
  const withoutNotes = normalized.replace(/\s*\([^)]*\)/g, '').trim();
  if (withoutNotes.length <= maxLength) return withoutNotes;

  // Prefer whole parts and a precise "+ N more" over a character-level ellipsis.
  const parts = withoutNotes.split(/\s+\+\s+/).filter(Boolean);
  for (let visibleCount = parts.length - 1; visibleCount >= 1; visibleCount -= 1) {
    const hiddenCount = parts.length - visibleCount;
    const candidate = `${parts.slice(0, visibleCount).join(' + ')} + ${hiddenCount} more`;
    if (candidate.length <= maxLength) return candidate;
  }

  // Single long entries have no safe split; cut at a word boundary.
  const prefix = withoutNotes.slice(0, maxLength - 1);
  const boundary = prefix.lastIndexOf(' ');
  return `${(boundary > 0 ? prefix.slice(0, boundary) : prefix).trimEnd()}…`;
}

/** Canonicalize a material reference for the local name table, whatever filename spelling it arrived in. */
export function normalizeGroupTextureReference(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^materials\//i, '')
    .replace(/^textures\//i, '')
    .replace(/\.(?:vmt|vtf|webp|png)$/i, '')
    .replace(/^\/+/, '')
    .toLowerCase();
}

/** Visible part for a compositor bucket. Compares with the shader's rounded bucket rule, since red values are not always multiples of 16. */
export function lookupGroupNameForBucket(groupsRef: string, bucket: number): string | null {
  const rawGroupId = rawGroupIdForBucket(bucket);
  if (rawGroupId === null) return null;
  const ref = normalizeGroupTextureReference(groupsRef);
  const supplemental = PAINTKIT_TOOL_GROUP_NAMES[ref]?.[rawGroupId];
  if (supplemental) return supplemental;
  const texture = groupNameReference?.textures[ref];
  if (!texture) return null;
  const names = new Set(Object.entries(texture.groups)
    .filter(([rawId]) => Math.round(Number(rawId) / 16) === bucket)
    .map(([, name]) => name));
  return names.size === 1 ? [...names][0] : null;
}

export interface CompatibleGroupTexture {
  readonly ref: string;
  readonly label: string;
}

function groupTextureLayoutNumber(ref: string): number {
  return Number(ref.match(/_groups_?0*([1-9]\d*)$/i)?.[1] ?? 1);
}

/** Return every curated stock group-map layout for the same weapon. */
export function compatibleGroupTextures(groupsRef: string): CompatibleGroupTexture[] {
  const normalized = normalizeGroupTextureReference(groupsRef);
  if (PAINTKIT_TOOL_GROUP_NAMES[normalized]) {
    return Object.keys(PAINTKIT_TOOL_GROUP_NAMES).map((ref, index) => ({
      ref,
      label: `Layout ${index + 1}`,
    }));
  }
  const current = groupNameReference?.textures[normalized];
  if (!current) return [];
  return Object.entries(groupNameReference?.textures ?? {})
    .filter(([, entry]) => entry.weapon === current.weapon)
    .map(([ref]) => ({ ref, number: groupTextureLayoutNumber(ref) }))
    .sort((left, right) => left.number - right.number || left.ref.localeCompare(right.ref))
    .map(({ ref, number }) => ({ ref, label: `Layout ${number}` }));
}
