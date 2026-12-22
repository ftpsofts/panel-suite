import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Rating from '@mui/material/Rating';
import Slider from '@mui/material/Slider';

/**
 * Intentionally unimported heavy MUI adapter module used to verify tree-shaking
 * and absence of unused MUI components in mixed-library bundle analysis (M2 gate).
 */
export const UNUSED_MUI_SENTINEL = '__PS_UNUSED_MUI_EXTRA_MODULE_SENTINEL__';

export function MuiUnusedExtraWidget({ label }: { label: string }) {
  return (
    <Accordion data-testid="unused-mui-extra" data-sentinel={UNUSED_MUI_SENTINEL}>
      <AccordionSummary>{label}</AccordionSummary>
      <AccordionDetails>
        <Rating value={4} readOnly />
        <Slider defaultValue={50} />
      </AccordionDetails>
    </Accordion>
  );
}
