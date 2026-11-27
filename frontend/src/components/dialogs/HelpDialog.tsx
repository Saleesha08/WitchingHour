import { HowToPlay } from '../layout/HowToPlay';
import { Dialog } from './Dialog';

interface HelpDialogProps {
  open: boolean;
  onClose: () => void;
  /** Phones have no room for the header's shield button, so this is their way in. */
  onOpenFairness: () => void;
}

export function HelpDialog({ open, onClose, onOpenFairness }: HelpDialogProps) {
  return (
    <Dialog open={open} onClose={onClose} title="Help">
      <HowToPlay />
      <button className="text-button" onClick={onOpenFairness}>
        Provably fair: check each round's seeds
      </button>
    </Dialog>
  );
}
