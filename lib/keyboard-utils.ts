export interface KeyModifiers {
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
}

export interface KeyBinding {
  key: string;
  modifiers?: KeyModifiers;
  action: () => void | Promise<void>;
  description: string;
}

export const isInputElement = (element: Element | null): boolean => {
  if (!element) return false;

  const tagName = element.tagName.toLowerCase();
  return (
    tagName === 'input' ||
    tagName === 'textarea' ||
    tagName === 'select' ||
    element.getAttribute('contenteditable') === 'true'
  );
};

export const matchesKey = (
  event: KeyboardEvent,
  key: string,
  modifiers?: KeyModifiers
): boolean =>
  event.key.toLowerCase() === key.toLowerCase() &&
  event.shiftKey === (modifiers?.shift ?? false) &&
  event.ctrlKey === (modifiers?.ctrl ?? false) &&
  event.altKey === (modifiers?.alt ?? false) &&
  event.metaKey === (modifiers?.meta ?? false);

export const shouldIgnoreEvent = (event: KeyboardEvent): boolean => {
  return isInputElement(event.target as Element);
};
