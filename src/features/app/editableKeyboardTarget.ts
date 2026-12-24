/** True for a place where the user types: app shortcuts leave its keys alone. */
export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable ||
    target.getAttribute('role') === 'textbox' ||
    Boolean(target.closest('[role="textbox"], [role="dialog"] input, [role="dialog"] textarea, [contenteditable="true"]'))
  );
}
