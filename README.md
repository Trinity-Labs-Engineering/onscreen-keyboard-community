## Aims of this branch

[Contributing](CONTRIBUTING.md) · [Software licence and exceptions](COPYING/COMMUNITY.md)
The current Artemis On-Screen keyboard (main branch) has a few weaknesses:
1. Scaling can be inconsistent, since it is called directly in React
    - This can be witnessed in the webkiosk
2. If there is no active kiosk, then there is no way for the user to input text, since it is called directly in React

To solve this, the key thing to implement will be the onscreen keyboard as a system level on screen keyboard, with exactly the same form factor and layouts as the existing react implementation, but on a level where the CM% can see it as a react independant OSK.

It should also match the gesture colouring as closely as possible while still remaining performant. Ideas on where you could start can be found in this chat, but take it with a pinch of salt (Gemini):


1. Choose a Native WebView Wrapper (Avoid Electron)

On Raspberry Pi OS Lite, Electron brings massive memory overhead and lacks native support for Wayland's wlr-layer-shell protocol (which is required for panels, docks, and OSKs). Instead, use WebKitGTK via one of these approaches:
• Tauri (Rust + WebKitGTK): Packages your existing React dist/ folder into a tiny native binary with an IPC bridge to execute system commands.
• Custom Python/C++ + WebKitGTK (gtk-layer-shell): A ~50-line script using PyGObject (gi), WebKit2, and gtk-layer-shell to render your built React app directly as a Wayland layer surface. (This is the cleanest route for labwc because you get direct control over Wayland layer properties.)

2. Configure the Wayland Layer & Focus Rules

For an OSK to work, tapping a key must not steal focus from the text input field you are typing into. labwc natively supports the zwlr_layer_shell_v1 protocol.
If using Python + gtk-layer-shell, configure your window with these exact properties before showing it:
• Layer: Set to GtkLayerShell.Layer.OVERLAY (or TOP) so it floats above normal windows.
• Anchors: Anchor to BOTTOM, LEFT, and RIGHT to dock it cleanly at the bottom of your touchscreen.
• Keyboard Interactivity: Set GtkLayerShell.set_keyboard_mode(window, GtkLayerShell.KeyboardMode.NONE). This is the critical setting that tells labwc to route touch clicks to your React UI while keeping keyboard focus locked on the background application.
• Exclusive Zone: Call GtkLayerShell.auto_exclusive_zone_enable(window) if you want labwc to automatically resize maximized windows above the keyboard rather than covering their bottom edge.
(Note: If you use Tauri or a standard window instead of gtk-layer-shell, you will struggle with focus-stealing because standard xdg-shell windows take focus on click.)

3. Wire React Key Presses to Wayland Input Injection

Modify your React keyboard component's onKeyPress handler so that instead of updating local React state, it sends the key name/character to your native wrapper. Your wrapper then injects it into the OS.
Because labwc supports the Wayland virtual keyboard protocol (zwp_virtual_keyboard_v1) out of the box, you have two main injection backends:
• wtype (Recommended for labwc): A lightweight CLI tool that uses Wayland's native virtual keyboard protocol.
	• Install via sudo apt install wtype.
	• When React sends "a", your backend runs wtype a. When React sends "Backspace", it runs wtype -k BackSpace.
	• Pros: No root permissions or background daemons required, and handles Unicode/UTF-8 characters cleanly.
• ydotool / uinput (Fallback for XWayland/Kiosk edge cases): Emulates a hardware keyboard at the Linux kernel level (/dev/uinput).
	• Install via sudo apt install ydotool and add your user to the input group.
	• Pros: Works everywhere, including TTYs and stubborn XWayland apps, though it requires managing the ydotoold background daemon and maps raw Linux keycodes rather than symbols.

4. Architecture & Autostart in labwc

1. Build the React App: Run npm run build to generate static HTML/JS/CSS files so you don't need a Node dev server running in production.
2. Load into WebKitGTK: Point your gtk-layer-shell wrapper to file:///path/to/your/react/build/index.html (or serve it locally via a lightweight embedded HTTP server if your React router requires it).
3. Register the IPC Bridge: In WebKitGTK, register a script message handler (window.webkit.messageHandlers.keyPress.postMessage(...)) so your React buttons trigger the Python/C++ wtype execution with near-zero latency.
4. Autostart in labwc: Add your wrapper launch command to ~/.config/labwc/autostart (ending with &) so it boots seamlessly into your Lite session.
If you share which React keyboard library your repo uses (e.g., react-simple-keyboard or custom) and how you want the keyboard triggered (always visible, toggled via a panel icon, or auto-popup on text focus), I can write the exact Python + gtk-layer-shell + WebKitGTK wrapper script and React IPC bridge for your CM5.

# Original Artemis On-Screen Keyboard README

Shared on-screen keyboard for Artemis. Houston and Launchpad use the React
component. The native JUCE keyboard is in `native/JuceKeyboard.h`.

The package intentionally ships its TypeScript and CSS source. Vite compiles it
as part of each host application, so the keyboard uses the host's React runtime
and remains compatible with both React 18 and React 19.

## Usage

Add the sibling package to an Artemis UI:

```json
"@artemis-os/on-screen-keyboard": "file:../../onscreen-keyboard"
```

Then mount one keyboard alongside the application root:

```tsx
import { OnScreenKeyboard } from '@artemis-os/on-screen-keyboard';

<OnScreenKeyboard squareOverlay />
```

Houston and Launchpad use `squareOverlay` for a bottom overlay with square keys.
Launchpad’s native recovery terminal and Wayland app launcher use the GTK
implementation in `native/gtk_keyboard`.

The keyboard opens for editable inputs, textareas, and content-editable
elements. An editable element inside `[data-osk-persistent="true"]` keeps the
keyboard visible while non-navigation content in that container is tapped.
Set `autocapitalize="off"` (React: `autoCapitalize="off"`) on case-sensitive
fields such as terminal inputs to disable automatic shift at the start of text
and after spaces. Manual Shift and Caps Lock remain available.

Add `data-osk-mode="numpad"` to an editable field to show a one-row keyboard
containing only HIDE, 0–9, and DEL. The host field remains responsible for any
range validation.

## JUCE host

Compile `native/JuceKeyboard.cpp` into the JUCE target and include
`native/JuceKeyboard.h`. Own one `artemis::osk::JuceKeyboard` as a sibling of
the content root, pass the top-level editor and content root to its constructor,
then call `layoutIn(editor.getLocalBounds())` when the editor resizes. It opens
for focused `juce::TextEditor` children of the root and keeps focus on the
editor when a key is tapped. `HIDE` gives focus away and closes the keyboard;
`ENTER` sends a return key to the editor and closes it. Set a numeric editor's
component ID to `osk-numpad` to show only HIDE, digits, and DEL.

## Licence and acknowledgements

[Licence, credits and third-party terms](COPYING/README.md)
