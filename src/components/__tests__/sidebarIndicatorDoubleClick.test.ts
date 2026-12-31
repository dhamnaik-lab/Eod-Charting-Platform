import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sidebar = readFileSync(resolve(__dirname, '../Sidebar.tsx'), 'utf8').replace(/\r\n/g, '\n');
const start = sidebar.indexOf('const renderIndicatorRow = useCallback(');
const row = sidebar.slice(start, sidebar.indexOf('const overlayIndicators = useMemo(', start));

describe('an indicator in the sidebar', () => {
  it('goes on the chart with a double-click, the + button, Enter or Space, and not with one click', () => {
    expect(start).toBeGreaterThan(0);
    expect(row).toContain('onDoubleClick={() => addIndicatorCatalog(item.id)}');
    expect(row).toContain('if (event.detail === 0) addIndicatorCatalog(item.id);');
    expect(row).not.toContain('onClick={() => addIndicatorCatalog(item.id)}');
    // The double-click, the keys and the + button: no other place adds one.
    expect(row.match(/addIndicatorCatalog\(item\.id\)/g)).toHaveLength(3);
  });
});
