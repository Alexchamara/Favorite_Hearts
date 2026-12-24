import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/**
 * The demo's help tooltip (.fh-info, .fh-tooltip): a small "i" button that opens the details left out of the text
 * beside it. Opened by a press, not by hovering, so it works the same on a phone and by keyboard.
 */
export function HelpNote({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="fh-info" aria-label={label}>
          <Info size={16} aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="fh-tooltip" aria-label={label} sideOffset={6} collisionPadding={12}>
        {children}
      </PopoverContent>
    </Popover>
  );
}
