/**
 * Saves the last change when the user leaves the app: closing from the taskbar takes the focus
 * first, and Alt+F4 starts with Alt. Close in the title bar saves by itself. The returned function
 * stops it.
 */
export function startSavingOnLeave(save: () => Promise<void>): () => void {
  const onBlur = () => void save();
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Alt' && !event.repeat) void save();
  };
  window.addEventListener('blur', onBlur);
  window.addEventListener('keydown', onKeyDown, true);
  return () => {
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('keydown', onKeyDown, true);
  };
}
