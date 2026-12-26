import { useRef, type ComponentProps } from 'react';

import { linkFile, linkHandle, type PickedTexture, type TextureLink } from '../../workbench/textureLink';
import { TEXTURE_FILE_ACCEPT } from '../../workbench/textureImport';
import { Button } from '../primitives/Button';

/** Picks a texture with the system's file dialog, linked to its file where the browser can. */
export function TexturePickButton({ current, onPick, ...props }: Omit<ComponentProps<typeof Button>, 'onClick'> & {
  /** The file being replaced. The dialog opens in its folder. */
  current?: TextureLink;
  onPick: (picked: PickedTexture) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pickingRef = useRef(false);

  const pick = async () => {
    if (!window.showOpenFilePicker) return inputRef.current?.click();
    if (pickingRef.current) return;
    pickingRef.current = true;
    try {
      const [handle] = await window.showOpenFilePicker({
        id: 'textures',
        startIn: current?.handle,
        types: [{ description: 'Textures', accept: { 'image/*': TEXTURE_FILE_ACCEPT.split(',') } }],
      });
      onPick(await linkHandle(handle));
    } catch (cause) {
      const closed = cause instanceof DOMException && cause.name === 'AbortError';
      // Blocked, as by a browser policy. The plain input still works.
      if (!closed) inputRef.current?.click();
    } finally {
      pickingRef.current = false;
    }
  };

  return (
    <>
      <Button {...props} onClick={() => void pick()} />
      <input
        ref={inputRef}
        type="file"
        accept={TEXTURE_FILE_ACCEPT}
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void linkFile(file).then(onPick);
        }}
      />
    </>
  );
}
