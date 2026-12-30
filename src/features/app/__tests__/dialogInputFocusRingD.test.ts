import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

function styleBlock(source: string, name: string): string {
  const start = source.indexOf(`const ${name}`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('};', start));
}

// Phase D visual-QA fix: an inline outline:'none' beats the zero-specificity A1 :where() ring,
// so the focused field showed only a caret. These dialog fields must leave outline to the A1 rule.
const DIALOG_FIELD_STYLES: ReadonlyArray<[string, string[]]> = [
  ['src/components/CompareOverlayDialog.tsx', ['searchInputStyle']],
  ['src/components/WatchlistDialogs.tsx', ['inputStyle']],
  ['src/components/IndicatorPickerDialog.tsx', ['searchInputStyle']],
  ['src/components/ChartSettingsDialog.tsx', ['fieldControlStyle']],
  ['src/components/CustomFormulaDialog.tsx', ['textInputStyle', 'textareaStyle']],
  ['src/components/IndicatorSettingsDialog.tsx', ['inputStyle', 'selectFieldStyle']],
  ['src/components/ChartDrawingPropertiesDialog.tsx', ['propertyInputStyle', 'priceInputStyle']],
  // The fields of both small settings windows are made of these.
  ['src/components/common/CompactSettings.tsx', ['compactInputStyle', 'compactSelectStyle']],
  ['src/components/ToolbarChartPatternSettingsDialog.tsx', ['selectStyle']],
];

describe('dialog field focus ring (Phase D QA)', () => {
  it('keeps inline outline:none off dialog input, select and textarea styles', () => {
    for (const [path, names] of DIALOG_FIELD_STYLES) {
      const source = read(path);
      for (const name of names) {
        expect(styleBlock(source, name), `${path} ${name}`).not.toMatch(/outline:\s*['"]none/);
      }
    }
    expect(read('src/components/ChartDrawingPropertiesDialog.tsx')).not.toMatch(/outline:\s*['"]none/);
  });
});
