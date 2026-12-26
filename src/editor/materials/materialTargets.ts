import type { ProtoDefKitMessages, ProtoDefKitWeaponSlot } from '../../protodefs/types';
import { asItem } from '../../protodefs/messages';
import { readAtPath } from '../mutationCore';

/** One weapon's current material_override state, ready for a provenance-correct write. */
export interface WeaponMaterialTargetInfo {
  readonly weaponKey: string;
  readonly target: ProtoDefKitWeaponSlot;
  /** The authored override path, or null when this weapon uses its stock material. */
  readonly overridePath: string | null;
}

/**
 * Reads each resolved weapon slot's item_data.material_override at its exact authored path,
 * for named fields and repeated items alike. Weapons without a resolved slot are skipped.
 */
export function discoverWeaponMaterialTargets(
  messages: ProtoDefKitMessages,
  slots: readonly ProtoDefKitWeaponSlot[],
): WeaponMaterialTargetInfo[] {
  const targets: WeaponMaterialTargetInfo[] = [];
  for (const slot of slots) {
    const item = asItem(readAtPath(messages, slot.path));
    if (!item) continue;
    const override = item.data?.material_override;
    targets.push({
      weaponKey: slot.weaponKey,
      target: slot,
      overridePath: typeof override === 'string' && override.trim() ? override.trim() : null,
    });
  }
  return targets;
}

/** Preset material paths follow models/paintkits/<preset>/<weapon-key>. */
export function materialPresetPath(presetId: string, weaponKey: string): string {
  const presetDirectory = presetId === 'macaw-metallic' ? 'macaw' : presetId;
  return `models/paintkits/${presetDirectory}/${weaponKey}`;
}
