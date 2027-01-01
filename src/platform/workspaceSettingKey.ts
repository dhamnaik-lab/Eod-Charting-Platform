/** The persisted chart workspace is UI metadata; its writes cannot change EOD bars. */
export const WORKSPACE_SETTING_KEY = 'workspace.chartLayout.v1';

/**
 * UX-25: a copy of the workspace as it was stored before chart groups were saved with it.
 * UI metadata too; its writes cannot change EOD bars.
 */
export const WORKSPACE_BEFORE_GROUPS_SETTING_KEY = `${WORKSPACE_SETTING_KEY}.before-groups`;

/** H-21: the drawings of each symbol. UI metadata too; its writes cannot change EOD bars. */
export const SYMBOL_DRAWINGS_SETTING_KEY = 'drawings.bySymbol.v1';
