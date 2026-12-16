import { readAppSettings, writeAppSettings } from '@/features/app/appSettingsService';
import type { PatternSetChange, SavedPatternSet } from '@/features/scanner/patternSets';

// P2: pattern sets live in the profile's scanner workspace. Every change reads the saved
// settings again and writes back only `patternSets`, so it never replaces workspace changes
// made elsewhere (the Scanner window keeps the stored sets when it saves its workspace).

export async function readSavedPatternSets(): Promise<SavedPatternSet[]> {
  const settings = await readAppSettings();
  return settings.scannerWorkspace.patternSets ?? [];
}

/** Applies `change` to the latest saved sets and saves the result; throws with its error. */
export async function updateSavedPatternSets(
  change: (current: readonly SavedPatternSet[]) => PatternSetChange,
): Promise<{ sets: SavedPatternSet[]; set: SavedPatternSet | null }> {
  const settings = await readAppSettings();
  const outcome = change(settings.scannerWorkspace.patternSets ?? []);
  if (!outcome.ok) throw new Error(outcome.error);
  await writeAppSettings({
    ...settings,
    scannerWorkspace: { ...settings.scannerWorkspace, patternSets: outcome.sets },
  });
  return { sets: outcome.sets, set: outcome.set };
}
