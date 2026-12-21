import { loadKeyboardLayout, type KeyboardLayout } from './layout';
import {
  type AnimationEvent as ReactAnimationEvent,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import './onscreen-keyboard.css';
import { ON_SCREEN_KEYBOARD_DISMISS_EVENT } from './control';

type TextControl = HTMLInputElement | HTMLTextAreaElement;
type EditableElement = TextControl | HTMLElement;
type KeyboardLayer = 'accent' | 'alpha' | 'symbol' | 'number' | 'numpad';
type KeyboardAction = 'hide' | 'delete' | 'shift' | 'enter' | 'layer';

type TextButton = {
  type: 'key';
  keyValue: string;
  label: string;
  span: number;
  className?: string;
};

type PressButton = {
  type: 'press';
  keyValue: string;
  code: string;
  label: string;
  ariaLabel?: string;
  span: number;
  className?: string;
};

type ActionButton = {
  type: 'action';
  action: KeyboardAction;
  label: string;
  span: number;
  active?: boolean;
  className?: string;
  layer?: KeyboardLayer;
};

type KeyboardButton = TextButton | PressButton | ActionButton;
type KeyFlash = { keyId: string; phase: 'a' | 'b' };

const KEYBOARD_LAYER_ALPHA: KeyboardLayer = 'alpha';
const KEYBOARD_LAYER_SYMBOL: KeyboardLayer = 'symbol';
const KEYBOARD_LAYER_NUMBER: KeyboardLayer = 'number';
const KEYBOARD_LAYER_NUMPAD: KeyboardLayer = 'numpad';
const DELETE_CLEAR_HOLD_MS = 1000;
const deleteHoldStyle = { '--osk-delete-hold-duration': `${DELETE_CLEAR_HOLD_MS}ms` } as CSSProperties;

const SUPPORTED_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);

function isTextControl(element: EditableElement): element is TextControl {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
}

function supportsSelection(element: TextControl): boolean {
  return element instanceof HTMLTextAreaElement || !['email', 'number'].includes(element.type);
}

function setUnselectableInputValue(element: HTMLInputElement, value: string) {
  // Email and number inputs reject setRangeText/setSelectionRange. Use the
  // native setter so React-controlled login forms receive the input event as
  // a real value change, rather than having React's value tracker swallow it.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(element, value);
  else element.value = value;
}

function isSupportedInput(input: HTMLInputElement): boolean {
  return !input.readOnly && !input.disabled && SUPPORTED_INPUT_TYPES.has(input.type);
}

function getEditableTarget(target: EventTarget | null): EditableElement | null {
  if (!(target instanceof HTMLElement)) {
    return null;
  }

  if (target instanceof HTMLTextAreaElement && !target.readOnly && !target.disabled) {
    return target;
  }

  if (target instanceof HTMLInputElement && isSupportedInput(target)) {
    return target;
  }

  if (target.isContentEditable) {
    return target;
  }

  const editableParent = target.closest('[contenteditable="true"], [contenteditable="plaintext-only"]');
  return editableParent instanceof HTMLElement && editableParent.isContentEditable ? editableParent : null;
}

function keepsKeyboardVisible(element: EditableElement | null): boolean {
  return Boolean(element?.isConnected && element.closest('[data-osk-persistent="true"]'));
}

/**
 * Some short-lived inputs, such as the Jam exit name field, must keep the
 * surrounding screen at its normal size while the keyboard is open.  The
 * keyboard still covers the lower part of the screen, but it does not publish
 * a safe area for the application shell to reserve.
 */
function overlaysPageContent(element: EditableElement | null): boolean {
  return Boolean(element?.isConnected && element.closest('[data-osk-layout="overlay"]'));
}

function keyboardSizeClass(element: EditableElement | null): string {
  if (!element?.isConnected) return '';
  const size = element.closest('[data-osk-size="compact"], [data-osk-size="square"]')?.getAttribute('data-osk-size');
  return size ? `osk-root--${size}` : '';
}

function emitInputEvent(element: EditableElement, inputType: string, data: string | null) {
  const event =
    typeof InputEvent !== 'undefined'
      ? new InputEvent('input', { bubbles: true, inputType, data })
      : new Event('input', { bubbles: true });
  element.dispatchEvent(event);
}

function insertText(element: EditableElement, text: string) {
  element.focus();

  if (isTextControl(element)) {
    if (element instanceof HTMLInputElement && !supportsSelection(element)) {
      setUnselectableInputValue(element, element.value + text);
      emitInputEvent(element, 'insertText', text);
      return;
    }
    const start = element.selectionStart ?? element.value.length;
    const end = element.selectionEnd ?? element.value.length;
    element.setRangeText(text, start, end, 'end');
    emitInputEvent(element, 'insertText', text);
    return;
  }

  document.execCommand('insertText', false, text);
}

function deleteText(element: EditableElement) {
  element.focus();

  if (isTextControl(element)) {
    if (element instanceof HTMLInputElement && !supportsSelection(element)) {
      setUnselectableInputValue(element, element.value.slice(0, -1));
      emitInputEvent(element, 'deleteContentBackward', null);
      return;
    }
    const start = element.selectionStart ?? element.value.length;
    const end = element.selectionEnd ?? element.value.length;

    if (start !== end) {
      element.setRangeText('', start, end, 'end');
      emitInputEvent(element, 'deleteContentBackward', null);
      return;
    }

    if (start > 0) {
      element.setRangeText('', start - 1, start, 'end');
      emitInputEvent(element, 'deleteContentBackward', null);
    }
    return;
  }

  document.execCommand('delete', false);
}

function clearText(element: EditableElement) {
  element.focus();

  if (isTextControl(element)) {
    if (element instanceof HTMLInputElement && !supportsSelection(element)) {
      setUnselectableInputValue(element, '');
      emitInputEvent(element, 'deleteContent', null);
      return;
    }
    element.setRangeText('', 0, element.value.length, 'end');
    emitInputEvent(element, 'deleteContent', null);
    return;
  }

  element.textContent = '';
  emitInputEvent(element, 'deleteContent', null);
}

function keyboardEventTarget(activeElement: EditableElement | null): EventTarget {
  if (activeElement?.isConnected) {
    return activeElement;
  }
  if (document.activeElement instanceof HTMLElement) {
    return document.activeElement;
  }
  return window;
}

function dispatchKeyboardLifecycle(
  activeElement: EditableElement | null,
  key: string,
  code: string,
  options: { shiftKey?: boolean } = {},
) {
  const target = keyboardEventTarget(activeElement);
  if (target instanceof HTMLElement) {
    target.focus();
  }

  const eventInit: KeyboardEventInit = {
    key,
    code,
    bubbles: true,
    cancelable: true,
    shiftKey: Boolean(options.shiftKey),
  };
  const keydownAccepted = target.dispatchEvent(new KeyboardEvent('keydown', eventInit));
  const keypressAccepted =
    key.length === 1 || key === 'Enter'
      ? target.dispatchEvent(new KeyboardEvent('keypress', eventInit))
      : true;

  return {
    acceptDefault: keydownAccepted && keypressAccepted,
    release: () => {
      target.dispatchEvent(new KeyboardEvent('keyup', eventInit));
    },
  };
}

function submitEditableForm(element: EditableElement): boolean {
  const form = isTextControl(element) ? element.form : element.closest?.('form');
  if (!form) {
    return false;
  }
  if (typeof form.requestSubmit === 'function') {
    form.requestSubmit();
    return true;
  }
  return form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function moveCaretInTextControl(element: TextControl, key: string): boolean {
  if (!supportsSelection(element)) return false;
  const length = element.value.length;
  const start = element.selectionStart ?? length;
  const end = element.selectionEnd ?? length;
  const collapsed = start === end;
  let next = key === 'ArrowLeft' || key === 'ArrowUp' ? start : end;

  if (key === 'ArrowLeft') {
    next = collapsed ? Math.max(0, start - 1) : start;
  } else if (key === 'ArrowRight') {
    next = collapsed ? Math.min(length, end + 1) : end;
  } else if (key === 'ArrowUp') {
    if (element instanceof HTMLTextAreaElement) {
      const lineStart = element.value.lastIndexOf('\n', next - 1) + 1;
      const column = next - lineStart;
      if (lineStart === 0) {
        next = 0;
      } else {
        const previousLineEnd = lineStart - 1;
        const previousLineStart = element.value.lastIndexOf('\n', previousLineEnd - 1) + 1;
        next = Math.min(previousLineStart + column, previousLineEnd);
      }
    } else {
      next = 0;
    }
  } else if (key === 'ArrowDown') {
    if (element instanceof HTMLTextAreaElement) {
      const lineStart = element.value.lastIndexOf('\n', next - 1) + 1;
      const column = next - lineStart;
      const lineEnd = element.value.indexOf('\n', next);
      if (lineEnd === -1) {
        next = length;
      } else {
        const nextLineStart = lineEnd + 1;
        const nextLineEndIndex = element.value.indexOf('\n', nextLineStart);
        const nextLineEnd = nextLineEndIndex === -1 ? length : nextLineEndIndex;
        next = Math.min(nextLineStart + column, nextLineEnd);
      }
    } else {
      next = length;
    }
  } else {
    return false;
  }

  element.setSelectionRange(next, next);
  return true;
}

function moveCaretInContentEditable(element: HTMLElement, key: string): boolean {
  if (!element.isContentEditable) {
    return false;
  }

  const selection = window.getSelection();
  if (!selection?.modify) {
    return false;
  }

  if (key === 'ArrowLeft') {
    selection.modify('move', 'backward', 'character');
    return true;
  }
  if (key === 'ArrowRight') {
    selection.modify('move', 'forward', 'character');
    return true;
  }
  if (key === 'ArrowUp') {
    selection.modify('move', 'backward', 'line');
    return true;
  }
  if (key === 'ArrowDown') {
    selection.modify('move', 'forward', 'line');
    return true;
  }
  return false;
}

function keyboardCodeForTextKey(key: string): string {
  if (key === ' ') {
    return 'Space';
  }
  if (/^[a-z]$/i.test(key)) {
    return `Key${key.toUpperCase()}`;
  }
  if (/^\d$/.test(key)) {
    return `Digit${key}`;
  }
  return key;
}

function characterBeforeCaret(element: EditableElement): string | null {
  if (isTextControl(element)) {
    const caret = element.selectionStart ?? element.value.length;
    return caret > 0 ? element.value.charAt(caret - 1) : null;
  }

  if (!element.isContentEditable) {
    return null;
  }

  const selection = window.getSelection();
  if (!selection?.rangeCount) {
    return null;
  }

  const range = selection.getRangeAt(0).cloneRange();
  if (!element.contains(range.startContainer)) {
    return null;
  }

  range.selectNodeContents(element);
  range.setEnd(selection.getRangeAt(0).startContainer, selection.getRangeAt(0).startOffset);
  const text = range.toString();
  return text.length ? text.charAt(text.length - 1) : null;
}

function shouldAutoShift(element: EditableElement | null): boolean {
  if (element?.getAttribute('autocapitalize') === 'off' || element?.getAttribute('autocapitalize') === 'none') {
    return false;
  }
  const previousCharacter = element ? characterBeforeCaret(element) : null;
  return previousCharacter === null || previousCharacter === ' ';
}

function isScrollableElement(element: HTMLElement): boolean {
  const style = window.getComputedStyle(element);
  const canScrollY = /(auto|scroll|overlay)/.test(style.overflowY || style.overflow);
  return canScrollY && element.scrollHeight > element.clientHeight + 1;
}

function getScrollContainer(element: HTMLElement): HTMLElement {
  let current: HTMLElement | null = element.parentElement;
  while (current) {
    if (isScrollableElement(current)) {
      return current;
    }
    current = current.parentElement;
  }

  const root = document.scrollingElement;
  return root instanceof HTMLElement ? root : document.documentElement;
}

function scrollElementIntoKeyboardSafeArea(
  element: HTMLElement,
  keyboardRoot: HTMLDivElement | null,
  margin = 14,
) {
  if (!keyboardRoot) {
    return;
  }

  const keyboardRect = keyboardRoot.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  const safeBottom = keyboardRect.top - margin;
  const safeTop = margin;

  let delta = 0;
  if (elementRect.bottom > safeBottom) {
    delta = elementRect.bottom - safeBottom;
  } else if (elementRect.top < safeTop) {
    delta = elementRect.top - safeTop;
  }

  if (Math.abs(delta) < 1) {
    return;
  }

  const container = getScrollContainer(element);
  if (container === document.scrollingElement || container === document.documentElement || container === document.body) {
    window.scrollBy({ top: delta, behavior: 'smooth' });
    return;
  }

  container.scrollBy({ top: delta, behavior: 'smooth' });
}

const textButton = (keyValue: string, label: string, span = 2, className = ''): TextButton => ({
  type: 'key',
  keyValue,
  label,
  span,
  className,
});

const actionButton = (
  action: KeyboardAction,
  label: string,
  span = 2,
  extra: Partial<Omit<ActionButton, 'type' | 'action' | 'label' | 'span'>> = {},
): ActionButton => ({
  type: 'action',
  action,
  label,
  span,
  ...extra,
});

const pressButton = (
  keyValue: string,
  label: string,
  span = 2,
  className = '',
  ariaLabel?: string,
): PressButton => ({
  type: 'press',
  keyValue,
  code: keyValue,
  label,
  ariaLabel,
  span,
  className,
});

interface KeyboardLocale {
  alphaRows?: readonly [string, string, string];
  accentRows: readonly [string, string];
  accentLabel: string;
  labels: Record<string, string>;
}

const keyboardLocales: Record<string, KeyboardLocale> = {
  es: {
    alphaRows: ['qwertyuiop', 'asdfghjklñ', 'zxcvbnm'], accentRows: ['áéíóúüñ¿¡€', 'asdfghjklñ'], accentLabel: 'ÁÉÍ',
    labels: { HIDE: 'OCULTAR', DEL: 'BORRAR', SHIFT: 'MAYÚS', ENTER: 'INTRO', SPACE: 'ESPACIO',
      'Left arrow': 'Flecha izquierda', 'Right arrow': 'Flecha derecha', 'Up arrow': 'Flecha arriba', 'Down arrow': 'Flecha abajo' },
  },
  pt: {
    alphaRows: ['qwertyuiop', 'asdfghjklç', 'zxcvbnm'], accentRows: ['áàâãéêíóôõ', 'úüçªº«»!?€'], accentLabel: 'ÃÇ',
    labels: { HIDE: 'OCULTAR', DEL: 'APAGAR', SHIFT: 'MAIÚS', ENTER: 'ENTER', SPACE: 'ESPAÇO',
      'Left arrow': 'Seta para a esquerda', 'Right arrow': 'Seta para a direita', 'Up arrow': 'Seta para cima', 'Down arrow': 'Seta para baixo' },
  },
  fr: {
    alphaRows: ['azertyuiop', 'qsdfghjklm', "wxcvbn'"], accentRows: ['àâäçéèêëîï', 'ôöùûüÿœæ«»'], accentLabel: 'ÉÇ',
    labels: { HIDE: 'MASQUER', DEL: 'EFFACER', SHIFT: 'MAJ', ENTER: 'ENTRÉE', SPACE: 'ESPACE',
      'Left arrow': 'Flèche gauche', 'Right arrow': 'Flèche droite', 'Up arrow': 'Flèche haut', 'Down arrow': 'Flèche bas' },
  },
  de: {
    alphaRows: ['qwertzuiop', 'asdfghjkl', 'yxcvbnm'], accentRows: ['äöüßéèáà€°', 'asdfghjkl'], accentLabel: 'ÄÖÜ',
    labels: { HIDE: 'AUSBL.', DEL: 'LÖSCHEN', SHIFT: 'UMSCH.', ENTER: 'EINGABE', SPACE: 'LEERTASTE',
      'Left arrow': 'Pfeil links', 'Right arrow': 'Pfeil rechts', 'Up arrow': 'Pfeil nach oben', 'Down arrow': 'Pfeil nach unten' },
  },
  nl: {
    accentRows: ['áéíóúäëïöü', 'àèêâôûçñ€'], accentLabel: 'ËÏ',
    labels: { HIDE: 'SLUITEN', DEL: 'WISSEN', SHIFT: 'SHIFT', ENTER: 'ENTER', SPACE: 'SPATIE',
      'Left arrow': 'Pijl links', 'Right arrow': 'Pijl rechts', 'Up arrow': 'Pijl omhoog', 'Down arrow': 'Pijl omlaag' },
  },
  ro: {
    accentRows: ['ăâîșț„”«»€', 'asdfghjkl'], accentLabel: 'ĂȘȚ',
    labels: { HIDE: 'ASCUNDE', DEL: 'ȘTERGE', SHIFT: 'MAJ', ENTER: 'ENTER', SPACE: 'SPAȚIU',
      'Left arrow': 'Săgeată la stânga', 'Right arrow': 'Săgeată la dreapta', 'Up arrow': 'Săgeată în sus', 'Down arrow': 'Săgeată în jos' },
  },
};

function keyboardRows(keyboardLayer: KeyboardLayer, shiftArmed: boolean, capsLock: boolean, decimal: boolean, locale?: KeyboardLocale, layout: KeyboardLayout = 'automatic'): KeyboardButton[][] {
  const shiftActive = shiftArmed || capsLock;
  const alphaButton = (letter: string) => {
    const key = shiftActive ? (letter === 'ß' ? 'ẞ' : letter.toUpperCase()) : letter;
    return textButton(key, key);
  };

  // Numpad fields opt in with data-osk-mode="numpad". Keep this row identical
  // to the numerical keyboard's top row so it remains visually consistent
  // with an optional decimal point for fractional entries.
  if (keyboardLayer === KEYBOARD_LAYER_NUMPAD) {
    return [[
      actionButton('hide', 'HIDE', decimal ? 1 : 2),
      ...Array.from(decimal ? '1234567890.' : '1234567890', (key) => textButton(key, key)),
      actionButton('delete', 'DEL', decimal ? 1 : 2),
    ]];
  }

  if (keyboardLayer === KEYBOARD_LAYER_SYMBOL) {
    return [
      [
        actionButton('hide', 'HIDE'),
        ...['!', '@', '#', '$', '%', '^', '&', '*', '(', ')'].map((key) => textButton(key, key)),
        actionButton('delete', 'DEL'),
      ],
      [
        actionButton('shift', 'SHIFT', 3, { active: shiftArmed, className: capsLock ? 'osk-key--caps-lock' : '' }),
        ...['[', ']', '{', '}', '<', '>', "'", '|', '"'].map((key) => textButton(key, key)),
        actionButton('enter', 'ENTER', 3),
      ],
      [
        actionButton('layer', 'ABC', 2, { layer: KEYBOARD_LAYER_ALPHA }),
        ...['?', ',', '.'].map((key) => textButton(key, key)),
        textButton(' ', 'SPACE', 6),
        ...['_', '=', '+', '-'].map((key) => textButton(key, key)),
        actionButton('layer', '123', 2, { layer: KEYBOARD_LAYER_NUMBER }),
      ],
    ];
  }

  if (keyboardLayer === KEYBOARD_LAYER_NUMBER) {
    return [
      [
        actionButton('hide', 'HIDE'),
        ...Array.from('1234567890', (key) => textButton(key, key)),
        actionButton('delete', 'DEL'),
      ],
      [
        actionButton('shift', 'SHIFT', 3, { active: shiftArmed, className: capsLock ? 'osk-key--caps-lock' : '' }),
        ...['-', '/', ':', ';', '(', ')', '£', '&', '@'].map((key) => textButton(key, key)),
        actionButton('enter', 'ENTER', 3),
      ],
      [
        actionButton('layer', '.?', 2, { layer: KEYBOARD_LAYER_SYMBOL }),
        ...['\\', '|', '~'].map((key) => textButton(key, key)),
        textButton(' ', 'SPACE', 6),
        pressButton('ArrowLeft', '←', 2, '', 'Left arrow'),
        pressButton('ArrowUp', '↑', 2, '', 'Up arrow'),
        pressButton('ArrowDown', '↓', 2, '', 'Down arrow'),
        pressButton('ArrowRight', '→', 2, '', 'Right arrow'),
        actionButton('layer', 'ABC', 2, { layer: KEYBOARD_LAYER_ALPHA }),
      ],
    ];
  }

  const layouts: Record<Exclude<KeyboardLayout, 'automatic'>, readonly [string, string, string]> = {
    qwerty: ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
    azerty: ['azertyuiop', 'qsdfghjkl', 'mwxcvbn'],
    dvorak: ['pyfgcrlaoe', 'uidhtnsqj', 'kxbmwvz'],
    alphabetical: ['abcdefghij', 'klmnopqrs', 'tuvwxyz'],
  };
  const [top, middle, bottom] = (layout === 'automatic' || keyboardLayer === 'accent')
    ? locale?.alphaRows ?? layouts.qwerty : layouts[layout];
  const [firstRow, secondRow] = keyboardLayer === 'accent' && locale ? locale.accentRows : [top, middle];
  const sideSpan = secondRow.length === 10 ? 2 : 3;
  return [
    [
      actionButton('hide', 'HIDE'),
      ...Array.from(firstRow, alphaButton),
      actionButton('delete', 'DEL'),
    ],
    [
      actionButton('shift', 'SHIFT', sideSpan, { active: shiftArmed, className: capsLock ? 'osk-key--caps-lock' : '' }),
      ...Array.from(secondRow, alphaButton),
      actionButton('enter', 'ENTER', sideSpan),
    ],
    [
      actionButton('layer', '123', 2, { layer: KEYBOARD_LAYER_NUMBER }),
      ...Array.from(bottom.slice(0, 3), alphaButton),
      ...(locale ? [actionButton('layer', keyboardLayer === 'accent' ? 'ABC' : locale.accentLabel, 2, {
        layer: keyboardLayer === 'accent' ? KEYBOARD_LAYER_ALPHA : 'accent',
      })] : []),
      textButton(' ', 'SPACE', locale ? 4 : 6),
      ...Array.from(bottom.slice(3), alphaButton),
      actionButton('layer', '.?', 2, { layer: KEYBOARD_LAYER_SYMBOL }),
    ],
  ];
}

export function OnScreenKeyboard({ squareOverlay = false }: { squareOverlay?: boolean } = {}) {
  const [layout, setLayout] = useState<KeyboardLayout>('automatic');
  useEffect(() => {
    const refresh = () => { void loadKeyboardLayout().then(setLayout); };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('artemis-keyboard-layout-change', refresh);
    return () => { window.removeEventListener('focus', refresh); window.removeEventListener('artemis-keyboard-layout-change', refresh); };
  }, []);
  const [activeElement, setActiveElement] = useState<EditableElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [shiftArmed, setShiftArmed] = useState(true);
  const [capsLock, setCapsLock] = useState(false);
  const [keyboardLayer, setKeyboardLayerState] = useState<KeyboardLayer>(KEYBOARD_LAYER_ALPHA);
  const [keyFlash, setKeyFlash] = useState<KeyFlash | null>(null);
  const [deleteHeld, setDeleteHeld] = useState(false);
  const keyboardRef = useRef<HTMLDivElement>(null);
  const activeElementRef = useRef<EditableElement | null>(null);
  const lastShiftPressRef = useRef(0);
  const deleteHoldTimerRef = useRef<number | null>(null);
  const deleteHoldPointerRef = useRef<number | null>(null);
  const deleteHoldTriggeredRef = useRef(false);

  const cancelDeleteHold = useCallback(() => {
    if (deleteHoldTimerRef.current !== null) {
      window.clearTimeout(deleteHoldTimerRef.current);
      deleteHoldTimerRef.current = null;
    }
    deleteHoldPointerRef.current = null;
    setDeleteHeld(false);
  }, []);


  useEffect(() => {
    activeElementRef.current = activeElement;
  }, [activeElement]);

  useEffect(() => {
    const dismissKeyboard = () => {
      cancelDeleteHold();
      activeElementRef.current?.blur?.();
      activeElementRef.current = null;
      setActiveElement(null);
      setVisible(false);
    };

    const handleFocusIn = (event: FocusEvent) => {
      const target = getEditableTarget(event.target);
      if (target && !target.closest('[data-osk-auto-open="false"]')) {
        const targetChanged = activeElementRef.current !== target;
        setActiveElement(target);
        setVisible(true);
        if (targetChanged) {
          cancelDeleteHold();
          setShiftArmed(shouldAutoShift(target));
          setCapsLock(false);
          lastShiftPressRef.current = 0;
          deleteHoldTriggeredRef.current = false;
          const numericField = target.inputMode === 'numeric' || target.inputMode === 'decimal'
            || (target instanceof HTMLInputElement && target.type === 'number');
          const useNumpad = target.dataset.oskMode === 'numpad' || (squareOverlay && numericField);
          setKeyboardLayerState(useNumpad ? KEYBOARD_LAYER_NUMPAD : KEYBOARD_LAYER_ALPHA);
        }
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (getEditableTarget(event.target)) {
        return;
      }
      if (target && keyboardRef.current?.contains(target)) {
        return;
      }

      const active = activeElementRef.current;
      const persistentDialog = active?.closest('[data-osk-persistent="true"]');
      const keepsInteractiveControlsOpen = persistentDialog?.matches('[data-osk-keep-controls="true"]');
      const explicitlyDismissesKeyboard = target instanceof Element
        && Boolean(target.closest('[data-osk-dismiss="true"]'));
      // Let dismiss controls finish their click before changing the keyboard-safe
      // viewport. Hiding here can move a modal button out from under the pointer
      // between pointerdown and pointerup, cancelling the action's first click.
      if (explicitlyDismissesKeyboard) {
        return;
      }
      // Settings dialogs are laid out for the keyboard-safe viewport. Keep it
      // displayed when their non-editable content is tapped. Opt-in editing
      // surfaces can also keep buttons and other controls from causing a
      // focus-loss flicker, while navigation actions may explicitly dismiss.
      if (
        persistentDialog &&
        target &&
        persistentDialog.contains(target) &&
        (
          keepsInteractiveControlsOpen ||
          !(target instanceof Element && target.closest('button, a'))
        )
      ) {
        return;
      }

      dismissKeyboard();
    };

    const handleClick = (event: globalThis.MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest('[data-osk-dismiss="true"]')) {
        return;
      }

      dismissKeyboard();
    };

    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('click', handleClick);
    document.addEventListener(ON_SCREEN_KEYBOARD_DISMISS_EVENT, dismissKeyboard);

    return () => {
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('click', handleClick);
      document.removeEventListener(ON_SCREEN_KEYBOARD_DISMISS_EVENT, dismissKeyboard);
    };
  }, [cancelDeleteHold, squareOverlay]);

  useEffect(() => {
    return () => {
      if (deleteHoldTimerRef.current !== null) {
        window.clearTimeout(deleteHoldTimerRef.current);
      }
      const root = document.documentElement;
      root.style.removeProperty('--osk-visible-height');
      root.style.setProperty('--osk-safe-area', '0px');
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const keyboardRoot = keyboardRef.current;
    const reserveSafeArea = !squareOverlay && !overlaysPageContent(activeElement);
    let frameId = 0;

    const updateSafeArea = () => {
      const keyboardHeight = visible && keyboardRoot ? Math.ceil(keyboardRoot.getBoundingClientRect().height) : 0;
      root.style.setProperty('--osk-visible-height', `${keyboardHeight}px`);
      root.style.setProperty('--osk-safe-area', `${reserveSafeArea ? keyboardHeight : 0}px`);
    };

    frameId = window.requestAnimationFrame(updateSafeArea);
    window.addEventListener('resize', updateSafeArea);

    const resizeObserver = visible && keyboardRoot && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(updateSafeArea)
      : null;
    if (resizeObserver && keyboardRoot) {
      resizeObserver.observe(keyboardRoot);
    }

    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener('resize', updateSafeArea);
      resizeObserver?.disconnect();
    };
  }, [activeElement, visible, squareOverlay]);

  useEffect(() => {
    if (squareOverlay || !visible || !activeElement || overlaysPageContent(activeElement)) {
      return;
    }

    const raf = window.requestAnimationFrame(() => {
      scrollElementIntoKeyboardSafeArea(activeElement, keyboardRef.current);
    });

    return () => window.cancelAnimationFrame(raf);
  }, [visible, activeElement, squareOverlay]);

  const decimal = activeElement?.dataset.oskDecimal === 'true' || activeElement?.inputMode === 'decimal';
  const locale = keyboardLocales[document.documentElement.lang];
  const rows = useMemo(() => keyboardRows(keyboardLayer, shiftArmed || capsLock, capsLock, decimal, locale, layout),
    [keyboardLayer, shiftArmed, capsLock, decimal, locale, layout]);

  const hideKeyboard = (force = false) => {
    if (!force && keepsKeyboardVisible(activeElementRef.current)) {
      return;
    }
    cancelDeleteHold();
    activeElement?.blur?.();
    activeElementRef.current = null;
    setActiveElement(null);
    setVisible(false);
  };

  const setKeyboardLayer = (nextLayer: KeyboardLayer) => {
    cancelDeleteHold();
    setKeyboardLayerState(nextLayer);
    setShiftArmed(nextLayer === KEYBOARD_LAYER_ALPHA && shouldAutoShift(activeElementRef.current));
    setCapsLock(false);
  };

  const updateShiftAfterTextKey = (key: string) => {
    if (keyboardLayer !== KEYBOARD_LAYER_ALPHA && keyboardLayer !== 'accent') {
      return;
    }

    setShiftArmed(capsLock ? true : key === ' ' && shouldAutoShift(activeElementRef.current));
  };

  const updateShiftAfterDeletion = (element: EditableElement | null) => {
    if ((keyboardLayer === KEYBOARD_LAYER_ALPHA || keyboardLayer === 'accent') && !capsLock) {
      setShiftArmed(shouldAutoShift(element));
    }
  };

  const pressKeyboardKey = (key: string, code: string, fallback?: () => void) => {
    const { acceptDefault, release } = dispatchKeyboardLifecycle(activeElement, key, code, {
      shiftKey: shiftArmed,
    });
    if (acceptDefault) {
      fallback?.();
    }
    release();
  };

  const handleKeyMouseDown = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };

  const handleDeletePointerEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (deleteHoldPointerRef.current === event.pointerId) cancelDeleteHold();
  };

  const handleDeletePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, keyId: string) => {
    const element = activeElementRef.current;
    if (!element || !event.isPrimary || event.button !== 0 || deleteHoldPointerRef.current !== null) return;
    event.preventDefault();
    deleteHoldPointerRef.current = event.pointerId;
    deleteHoldTriggeredRef.current = false;
    setKeyFlash(current => current?.keyId === keyId ? null : current);
    setDeleteHeld(true);
    deleteHoldTimerRef.current = window.setTimeout(() => {
      deleteHoldTimerRef.current = null;
      if (activeElementRef.current !== element || !element.isConnected) {
        cancelDeleteHold();
        return;
      }
      deleteHoldTriggeredRef.current = true;
      pressKeyboardKey('Backspace', 'Backspace', () => clearText(element));
      updateShiftAfterDeletion(element);
    }, DELETE_CLEAR_HOLD_MS);
  };

  const flashKey = (keyId: string) => {
    // Alternate animation names so a rapid second tap restarts the flash even
    // if the first animation has not finished yet.
    setKeyFlash((current) => ({
      keyId,
      phase: current?.phase === 'a' ? 'b' : 'a',
    }));
  };

  const handleAction = (item: ActionButton) => {
    if (item.action === 'delete') {
      const element = activeElement;
      pressKeyboardKey('Backspace', 'Backspace', () => {
        if (element) {
          deleteText(element);
        }
      });
      updateShiftAfterDeletion(element);
      return;
    }

    if (item.action === 'hide') {
      hideKeyboard(true);
      return;
    }

    if (item.action === 'layer') {
      setKeyboardLayer(item.layer ?? KEYBOARD_LAYER_ALPHA);
      return;
    }

    if (item.action === 'shift') {
      const now = Date.now();
      const doubleTap = now - lastShiftPressRef.current < 400;
      lastShiftPressRef.current = now;
      if (doubleTap) {
        setCapsLock(true);
        setShiftArmed(true);
      } else if (capsLock) {
        setCapsLock(false);
        setShiftArmed(false);
      } else {
        setShiftArmed((value) => !value);
      }
      return;
    }

    if (item.action === 'enter') {
      const element = activeElement;
      pressKeyboardKey('Enter', 'Enter', () => {
        if (!element) {
          return;
        }
        if (element instanceof HTMLTextAreaElement || (element instanceof HTMLElement && element.isContentEditable)) {
          insertText(element, '\n');
          return;
        }
        if (element instanceof HTMLInputElement) {
          submitEditableForm(element);
        }
      });
      if (!keepsKeyboardVisible(element)) {
        hideKeyboard();
      }
    }
  };

  const handlePressKey = (item: PressButton) => {
    const element = activeElement;
    pressKeyboardKey(item.keyValue, item.code, () => {
      if (!element) {
        return;
      }
      if (isTextControl(element)) {
        moveCaretInTextControl(element, item.keyValue);
        return;
      }
      if (element.isContentEditable) {
        moveCaretInContentEditable(element, item.keyValue);
      }
    });
  };

  const handleTextKey = (item: TextButton) => {
    const element = activeElement;
    pressKeyboardKey(item.keyValue, keyboardCodeForTextKey(item.keyValue), () => {
      if (element) {
        insertText(element, item.keyValue);
      }
    });
    updateShiftAfterTextKey(item.keyValue);
  };

  const renderButton = (item: KeyboardButton, rowIndex: number, itemIndex: number) => {
    const keyId = `${keyboardLayer}-${rowIndex}-${itemIndex}`;
    const flashPhase = keyFlash?.keyId === keyId ? keyFlash.phase : null;
    const isDelete = item.type === 'action' && item.action === 'delete';
    const classNames = [
      'osk-key',
      `osk-key--span-${item.span}`,
      item.className ?? '',
      'active' in item && item.active ? 'osk-key--active' : '',
      flashPhase ? `osk-key--flash-${flashPhase}` : '',
      isDelete && deleteHeld ? 'osk-key--delete-held' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const clickHandler = (event: ReactMouseEvent<HTMLButtonElement>) => {
      if (isDelete && deleteHoldTriggeredRef.current) {
        deleteHoldTriggeredRef.current = false;
        if (event.detail > 0) return;
      }
      // Restart the feedback after release so it remains visible once the
      // user's finger is no longer covering the key.
      flashKey(keyId);
      if (item.type === 'action') {
        handleAction(item);
      } else if (item.type === 'press') {
        handlePressKey(item);
      } else {
        handleTextKey(item);
      }
    };
    const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (isDelete) handleDeletePointerDown(event, keyId);
      else flashKey(keyId);
    };
    const handleAnimationEnd = (event: ReactAnimationEvent<HTMLButtonElement>) => {
      if (event.target !== event.currentTarget) {
        return;
      }
      setKeyFlash((current) => current?.keyId === keyId && current.phase === flashPhase ? null : current);
    };

    return (
      <button
        key={keyId}
        type="button"
        className={classNames}
        onMouseDown={handleKeyMouseDown}
        onPointerDown={handlePointerDown}
        onPointerUp={isDelete ? handleDeletePointerEnd : undefined}
        onPointerCancel={isDelete ? handleDeletePointerEnd : undefined}
        onPointerLeave={isDelete ? handleDeletePointerEnd : undefined}
        style={isDelete ? deleteHoldStyle : undefined}
        onAnimationEnd={handleAnimationEnd}
        onClick={clickHandler}
        aria-pressed={'active' in item && item.active ? true : undefined}
        aria-label={'ariaLabel' in item && item.ariaLabel ? locale?.labels[item.ariaLabel] ?? item.ariaLabel : undefined}
      >
        {locale?.labels[item.label] ?? item.label}
      </button>
    );
  };

  return (
    <div
      className={`osk-root ${visible ? 'osk-root--visible' : ''} ${squareOverlay ? 'osk-root--square-overlay' : keyboardSizeClass(activeElement)}`}
      ref={keyboardRef}
      aria-hidden={!visible}
    >
      <div className="osk-panel">
        {rows.map((row, rowIndex) => (
          <div key={`row-${rowIndex}`} className="osk-row">
            {row.map((item, itemIndex) => renderButton(item, rowIndex, itemIndex))}
          </div>
        ))}
      </div>
    </div>
  );
}
