export const keyboardLayouts = [
  { value: 'automatic', label: 'Automatic' },
  { value: 'qwerty', label: 'QWERTY' },
  { value: 'azerty', label: 'AZERTY' },
  { value: 'dvorak', label: 'Dvorak' },
  { value: 'alphabetical', label: 'Alphabetical' },
] as const;
export type KeyboardLayout = typeof keyboardLayouts[number]['value'];
const endpoint = 'http://127.0.0.1:8764/api/system/keyboard-layout';
export async function loadKeyboardLayout(): Promise<KeyboardLayout> {
  try {
    const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(2000) });
    const { layout } = await response.json();
    if (response.ok && keyboardLayouts.some(option => option.value === layout)) return layout;
  } catch { /* Use the language default when the device service is unavailable. */ }
  return 'automatic';
}
export async function saveKeyboardLayout(layout: KeyboardLayout): Promise<void> {
  const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(5000), body: JSON.stringify({ layout }) });
  if (!response.ok || (await response.json()).layout !== layout) throw new Error('Unable to save keyboard layout.');
  window.dispatchEvent(new Event('artemis-keyboard-layout-change'));
}
