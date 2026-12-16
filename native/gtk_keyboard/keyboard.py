"""Shared GTK layer-shell keyboard for native Wayland applications."""
from __future__ import annotations

import subprocess
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("GtkLayerShell", "0.1")
from gi.repository import GLib, Gtk, GtkLayerShell

from .model import Key, SPECIAL_KEY_NAMES, rows, shortcut_arguments


CLIPBOARD_SHORTCUTS = (
    ("Copy link", ("-M", "ctrl", "-k", "l", "-s", "150", "-k", "c", "-m", "ctrl")),
    ("Select all", ("-M", "ctrl", "-k", "a", "-m", "ctrl")),
    ("Copy", ("-M", "ctrl", "-k", "c", "-m", "ctrl")),
    ("Paste", ("-M", "ctrl", "-k", "v", "-m", "ctrl")),
    ("Switch app", ("-M", "alt", "-k", "Tab", "-m", "alt")),
)

KEYBOARD_CSS = b"""
.keyboard-panel { background: #121212; border-top: 1px solid #363636; padding: 0; }
.keyboard-row { padding: 0; }
.keyboard-tools button {
  min-height: 42px; margin: 2px; padding: 0 8px;
  border: 1px solid #53616c; border-radius: 6px;
  background: #293640; color: #edf3f7; font-size: 19px;
}
.osk-key {
  min-height: 0; margin: 0; padding: 0 5px;
  border: 1px solid rgba(255,255,255,0.16); border-radius: 3px;
  background: #121212; color: #ececec;
  font-family: "Creato Display", sans-serif; font-size: 32px; font-weight: 800;
}
.keyboard-row:last-child button:first-child { border-bottom-left-radius: 0; }
.keyboard-row:last-child button:last-child { border-bottom-right-radius: 0; }
.osk-key:active, .osk-key.active {
  border-color: #f15025; background: #f15025; color: white;
}
.osk-key.caps { border-color: #48dc78; background: #174e28; color: #72ed9a; }
"""


class RecoveryKeyboard(Gtk.Window):
    def __init__(self, on_hide, *, clipboard_tools: bool = False) -> None:
        super().__init__(title="Artemis Recovery Keyboard")
        self.on_hide = on_hide
        self.clipboard_tools = clipboard_tools
        self.layer = "alpha"
        self.shifted = True
        self.caps_lock = False
        self.last_shift_time = 0

        self.set_decorated(False)
        self.set_resizable(False)
        GtkLayerShell.init_for_window(self)
        GtkLayerShell.set_namespace(self, "artemis-recovery-keyboard")
        GtkLayerShell.set_layer(self, GtkLayerShell.Layer.OVERLAY)
        for edge in (GtkLayerShell.Edge.LEFT, GtkLayerShell.Edge.RIGHT, GtkLayerShell.Edge.BOTTOM):
            GtkLayerShell.set_anchor(self, edge, True)
        GtkLayerShell.set_keyboard_mode(self, GtkLayerShell.KeyboardMode.NONE)
        GtkLayerShell.set_exclusive_zone(self, -1)
        self.connect("delete-event", lambda *_args: True)
        self._render()

    @staticmethod
    def _size_row(row, allocation) -> None:
        # Each row is twelve regular keys wide.
        height = round(allocation.width / 12)
        if row.get_size_request().height != height:
            row.set_size_request(-1, height)

    def _render(self) -> None:
        child = self.get_child()
        if child is not None:
            self.remove(child)
        panel = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        panel.get_style_context().add_class("keyboard-panel")
        if self.clipboard_tools:
            toolbar = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, homogeneous=True)
            toolbar.get_style_context().add_class("keyboard-tools")
            for label, keys in CLIPBOARD_SHORTCUTS:
                button = Gtk.Button(label=label)
                button.set_focus_on_click(False)
                button.connect("clicked", self._shortcut, keys)
                toolbar.pack_start(button, True, True, 0)
            panel.pack_start(toolbar, False, False, 0)
        for row in rows(self.layer, self.shifted or self.caps_lock):
            row_box = Gtk.Grid()
            row_box.connect("size-allocate", self._size_row)
            row_box.set_column_homogeneous(True)
            row_box.get_style_context().add_class("keyboard-row")
            column = 0
            for key in row:
                button = Gtk.Button(label=key.label)
                button.set_vexpand(True)
                button.set_focus_on_click(False)
                button.get_style_context().add_class("osk-key")
                if key.action == "shift" and self.caps_lock:
                    button.get_style_context().add_class("caps")
                button.connect("clicked", self._pressed, key)
                row_box.attach(button, column, 0, key.span, 1)
                column += key.span
            panel.pack_start(row_box, False, False, 0)
        self.add(panel)
        panel.show_all()

    def _inject_text(self, value: str) -> None:
        try:
            # Reserve wtype's first synthetic keycode without pressing it.
            # Chromium treats that keycode as Escape and drops some symbols.
            subprocess.run(["wtype", "-p", "VoidSymbol", "-"], input=value.encode(), check=True, timeout=2)
        except (OSError, subprocess.SubprocessError) as exc:
            print(f"recovery keyboard could not type ({type(exc).__name__})", file=sys.stderr)

    def _inject_key(self, action: str) -> None:
        try:
            subprocess.run(["wtype", "-k", SPECIAL_KEY_NAMES[action]], check=True, timeout=2)
        except (OSError, subprocess.SubprocessError) as exc:
            print(f"recovery keyboard could not send {action}: {exc}", file=sys.stderr)

    def _shortcut(self, _button: Gtk.Button, keys: tuple[str, ...]) -> None:
        try:
            subprocess.run(["wtype", *shortcut_arguments(keys)], check=True, timeout=2)
        except (OSError, subprocess.SubprocessError) as exc:
            print(f"on-screen keyboard shortcut failed ({type(exc).__name__})", file=sys.stderr)

    def _pressed(self, _button: Gtk.Button, key: Key) -> None:
        if key.action == "hide":
            self.hide()
            self.on_hide()
            return
        if key.action == "layer":
            self.layer = key.value
            self._render()
            return
        if key.action == "shift":
            now = GLib.get_monotonic_time()
            if now - self.last_shift_time < 500_000:
                self.caps_lock = not self.caps_lock
                self.shifted = self.caps_lock
            else:
                self.shifted = not self.shifted
                if not self.shifted:
                    self.caps_lock = False
            self.last_shift_time = now
            self._render()
            return
        if key.action in SPECIAL_KEY_NAMES:
            self._inject_key(key.action)
            return

        self._inject_text(key.value)
        if self.shifted and not self.caps_lock and key.value.isalpha():
            self.shifted = False
            self._render()
