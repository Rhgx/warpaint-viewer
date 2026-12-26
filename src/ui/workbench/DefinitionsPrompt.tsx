import { PackageSearch, X } from 'lucide-react';
import { Button } from '../primitives/Button';
import { cn } from '../primitives/cn';
import { PATH_TEXT } from '../primitives/textStyles';
import { StagePrompt } from '../stage/StagePrompt';

/** Offers the definitions found in a mounted package, once per package; the Definitions tab keeps the offer after. */
export function DefinitionsPrompt({
  path,
  onImport,
  onDismiss,
}: {
  /** Package-relative path the definitions were found at. */
  path: string;
  onImport: () => void;
  onDismiss: () => void;
}) {
  return (
    <StagePrompt
      slot="definitions-prompt"
      icon={<PackageSearch className="flex-none text-accent" size={15} />}
      title="Import this package's war paint definitions too?"
      detail={<span className={cn('truncate text-dim', PATH_TEXT)} title={path}>{path}</span>}
    >
      <Button variant="primary" size="compact" onClick={onImport}>
        Import
      </Button>
      <Button variant="ghost" size="icon" aria-label="Dismiss" onClick={onDismiss}>
        <X size={13} />
      </Button>
    </StagePrompt>
  );
}
