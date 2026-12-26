// Pure preset data with no three.js imports, so src/ui can import it statically
// without pulling the lazily loaded viewer chunk into the main bundle.


export interface SheenPreset {
  id: string;
  label: string;
  red: [number, number, number];
  blu: [number, number, number];
}

// Values are g_KillStreakEffectsBase/Blue from c_tf_player.cpp, 0-255 sRGB divided to 0-1.
// Not converted to linear: the shader multiplies them straight into the cubemap sample, as Source does.
const rgb255 = (r: number, g: number, b: number): [number, number, number] => [r / 255, g / 255, b / 255];

export const SHEEN_PRESETS: SheenPreset[] = [
  { id: 'none', label: 'None', red: [0, 0, 0], blu: [0, 0, 0] },
  { id: 'team_shine', label: 'Team Shine', red: rgb255(200, 20, 15), blu: rgb255(40, 98, 200) },
  { id: 'deadly_daffodil', label: 'Deadly Daffodil', red: rgb255(242, 172, 10), blu: rgb255(242, 172, 10) },
  { id: 'manndarin', label: 'Manndarin', red: rgb255(255, 75, 5), blu: rgb255(255, 75, 5) },
  { id: 'mean_green', label: 'Mean Green', red: rgb255(100, 255, 10), blu: rgb255(100, 255, 10) },
  { id: 'agonizing_emerald', label: 'Agonizing Emerald', red: rgb255(40, 255, 70), blu: rgb255(40, 255, 70) },
  { id: 'villainous_violet', label: 'Villainous Violet', red: rgb255(105, 20, 255), blu: rgb255(105, 20, 255) },
  { id: 'hot_rod', label: 'Hot Rod', red: rgb255(255, 30, 255), blu: rgb255(255, 30, 255) },
];

export function getSheen(id: string): SheenPreset {
  return SHEEN_PRESETS.find((preset) => preset.id === id) ?? SHEEN_PRESETS[0];
}


export interface UnusualPreset {
  id: string;
  label: string;
}

export const UNUSUAL_PRESETS: UnusualPreset[] = [
  { id: 'none', label: 'None' },
  { id: 'hot', label: 'Hot' },
  { id: 'isotope', label: 'Isotope' },
  { id: 'cool', label: 'Cool' },
  { id: 'energy_orb', label: 'Energy Orb' },
  { id: 'sparkle', label: 'Community Sparkle' },
];


export interface ViewAnglePreset {
  id: string;
  label: string;
  dir: [number, number, number] | null; // null = default 3/4 inspect view
  framingScale?: number;
  cameraAttachment?: {
    position: [number, number, number];
    forward: [number, number, number];
    up?: [number, number, number];
  };
  /** Exact inventory-icon framing: preserve authored roll and lock input. */
  lockedCamera?: boolean;
}

interface IconCameraSource {
  key: string;
  iconCamera?: {
    position: [number, number, number];
    forward: [number, number, number];
    up: [number, number, number];
  };
}

/** Build the reset/default pose authored into a TF2 weapon model. */
export function weaponIconView(
  weapon: IconCameraSource | null | undefined,
  lockedCamera = false,
): ViewAnglePreset | undefined {
  if (!weapon?.iconCamera) return undefined;
  return {
    id: `icon-${weapon.key}`,
    label: 'Default',
    dir: null,
    cameraAttachment: weapon.iconCamera,
    lockedCamera,
  };
}

// normalize(1, 1, 1), computed by hand here to avoid a three.js import.
const ISO = 1 / Math.sqrt(3);

export const VIEW_ANGLES: ViewAnglePreset[] = [
  { id: 'default', label: 'Default', dir: null },
  { id: 'inventory-icon', label: 'Inventory Icon (Locked)', dir: null, lockedCamera: true },
  { id: 'front', label: 'Front', dir: [0, 0, 1] },
  { id: 'back', label: 'Back', dir: [0, 0, -1] },
  { id: 'left', label: 'Left', dir: [-1, 0, 0] },
  { id: 'right', label: 'Right', dir: [1, 0, 0] },
  { id: 'top', label: 'Top', dir: [0, 1, 0] },
  { id: 'bottom', label: 'Bottom', dir: [0, -1, 0] },
  { id: 'iso', label: 'Isometric', dir: [ISO, ISO, ISO] },
];

export const DEFAULT_VIEWER_FOV = 70;
// CEmbeddedItemModelPanel's inventory render uses the authored 54-degree icon
// FOV directly. At 128 square this reproduces the 77 x 86 pixel alpha bounds
// shared by TF2's shipped modern war-paint icons.
export const TF2_ITEM_PANEL_FOV = 54;
