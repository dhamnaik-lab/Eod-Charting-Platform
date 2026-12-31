import { getDrawingKindTitle } from '@/engine/DrawingMetadata';
import type { DrawingTool } from '@/engine/types';

/** The name of a tool, the same in every part of the app. The table of names is in DrawingMetadata. */
export function getDrawingToolLabel(tool: DrawingTool): string {
  if (tool === 'cursor') return 'Cursor';
  if (tool === 'crosshair') return 'Crosshair';
  return getDrawingKindTitle(tool);
}
