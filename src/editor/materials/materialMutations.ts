import type { ProtoDefKitMessages, ProtoDefKitWeaponSlot } from '../../protodefs/types';
import { asItem, type ItemDataMsg, type ItemMsg } from '../../protodefs/messages';
import { EditorMutationAmbiguityError, cloneMessages, readAtPath } from '../mutationCore';

export type WeaponMaterialTarget = ProtoDefKitWeaponSlot;

export interface WeaponMaterialUpdate {
  target: WeaponMaterialTarget;
  overridePath: string | null;
}

/** Locates the item message a weapon-slot path names, so its data can be read or replaced. */
function weaponSlotItem(
  messages: ProtoDefKitMessages,
  path: readonly string[],
): { owner: Record<string, unknown>; key: string; item: ItemMsg } | null {
  if (path[0] !== 'definition' || path.length < 2) return null;
  const parent = readAtPath(messages, path.slice(0, -1));
  if (!parent || typeof parent !== 'object') return null;
  const key = path.at(-1)!;
  const owner = parent as Record<string, unknown>;
  const item = asItem(owner[key]);
  return item ? { owner, key, item } : null;
}

/**
 * Writes or clears one weapon's item_data material_override. It is a plain string
 * on the weapon's own slot, not a shared variable, so it always writes the slot at target.path.
 */
export function setWeaponMaterialOverride(
  messages: ProtoDefKitMessages,
  target: WeaponMaterialTarget,
  overridePath: string | null,
): ProtoDefKitMessages {
  return setWeaponMaterialOverrides(messages, [{ target, overridePath }]);
}

/** Writes several per-weapon overrides through one cloned definition snapshot. */
export function setWeaponMaterialOverrides(
  messages: ProtoDefKitMessages,
  updates: readonly WeaponMaterialUpdate[],
): ProtoDefKitMessages {
  if (updates.length === 0) return messages;
  const next = cloneMessages(messages);
  let changed = false;
  for (const { target, overridePath } of updates) {
    const located = weaponSlotItem(next, target.path);
    if (!located) {
      throw new EditorMutationAmbiguityError(`Weapon "${target.weaponKey}" is not an editable slot on this definition.`);
    }
    const { owner, key, item } = located;
    const trimmed = overridePath?.trim() || null;
    const current = item.data?.material_override?.trim() || null;
    if (current === trimmed) continue;
    const data: ItemDataMsg = { ...item.data };
    if (trimmed) data.material_override = trimmed;
    else delete data.material_override;
    owner[key] = { ...item, data };
    changed = true;
  }
  return changed ? next : messages;
}
