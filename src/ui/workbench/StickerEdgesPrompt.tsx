import { TriangleAlert } from 'lucide-react';
import type { StickerEdgesState } from '../../source/contracts';
import { Button } from '../primitives/Button';
import { StagePrompt } from '../stage/StagePrompt';

/** Asked once per package; the Package tab keeps the switch after. */
export function StickerEdgesPrompt({ onEndedChange }: Pick<StickerEdgesState, 'onEndedChange'>) {
  return (
    <StagePrompt
      slot="sticker-edges-prompt"
      icon={<TriangleAlert className="flex-none text-accent" size={15} />}
      title="This war paint's stickers repeat across the weapon"
      detail={<span className="text-11 text-dim">TF2 repeats textures that have no edge setting.</span>}
    >
      <Button variant="primary" size="compact" onClick={() => onEndedChange(true)}>
        Stop Repeating
      </Button>
      <Button variant="ghost" size="compact" onClick={() => onEndedChange(false)}>
        Keep
      </Button>
    </StagePrompt>
  );
}
