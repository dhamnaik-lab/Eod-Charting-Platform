const CHART_TAB_MENU_WIDTH = 166;
const CHART_TAB_MENU_HEIGHT = 40;
const CHART_TAB_MENU_MARGIN = 8;

/**
 * Keep the tab context menu within the current window, including edge clicks. `menu` is the size of
 * the menu once it is drawn; a menu can open low on the screen, so it needs its real size.
 */
export function clampChartTabContextMenuPosition(
  x: number,
  y: number,
  viewportWidth: number,
  viewportHeight: number,
  menu: { width: number; height: number } = { width: CHART_TAB_MENU_WIDTH, height: CHART_TAB_MENU_HEIGHT },
): { x: number; y: number } {
  return {
    x: Math.min(Math.max(CHART_TAB_MENU_MARGIN, x), Math.max(CHART_TAB_MENU_MARGIN, viewportWidth - menu.width - CHART_TAB_MENU_MARGIN)),
    y: Math.min(Math.max(CHART_TAB_MENU_MARGIN, y), Math.max(CHART_TAB_MENU_MARGIN, viewportHeight - menu.height - CHART_TAB_MENU_MARGIN)),
  };
}
