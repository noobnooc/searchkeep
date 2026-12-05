import type { Attachment } from 'svelte/attachments';

/** Closes a popover on outside pointer-down or Escape (attach to the popover's wrapper). */
export function dismissable(isOpen: () => boolean, close: () => void): Attachment<HTMLElement> {
  return (node) => {
    const onDown = (e: PointerEvent) => {
      if (isOpen() && !node.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (isOpen() && e.key === 'Escape') {
        close();
        node.querySelector<HTMLElement>('[aria-expanded]')?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  };
}

/**
 * Keyboard use of a popover list (attach to the element with role="listbox"): it opens with focus
 * on the selected option, and the arrow keys, Home and End move between options.
 */
export const optionKeys: Attachment<HTMLElement> = (node) => {
  const options = () => [...node.querySelectorAll<HTMLElement>('[role="option"]')];
  (options().find((o) => o.getAttribute('aria-selected') === 'true') ?? options()[0])?.focus();
  const onKey = (e: KeyboardEvent) => {
    const list = options();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null;
    if (next === null || list.length === 0) return;
    e.preventDefault();
    list[(next + list.length) % list.length]!.focus();
  };
  node.addEventListener('keydown', onKey);
  return () => node.removeEventListener('keydown', onKey);
};
