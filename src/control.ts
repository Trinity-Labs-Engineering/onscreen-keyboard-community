export const ON_SCREEN_KEYBOARD_DISMISS_EVENT = 'artemis-os:osk-dismiss';

export function dismissOnScreenKeyboard(): void {
  if (typeof document === 'undefined') {
    return;
  }

  document.documentElement.style.setProperty('--osk-safe-area', '0px');
  document.dispatchEvent(new Event(ON_SCREEN_KEYBOARD_DISMISS_EVENT));
}
