"""Layouts and state for the native Artemis recovery keyboard.

This module deliberately has no GTK dependency so its layout can be tested on
build hosts.  It mirrors the shared React keyboard without importing React or
shipping a second web application.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Key:
    label: str
    value: str = ""
    span: int = 2
    action: str = "text"


def _text(value: str, label: str | None = None, span: int = 2) -> Key:
    return Key(label if label is not None else value, value, span)


def _action(action: str, label: str, span: int = 2, value: str = "") -> Key:
    return Key(label, value, span, action)


SPECIAL_KEY_NAMES = {
    "delete": "BackSpace",
    "enter": "Return",
    "left": "Left",
    "up": "Up",
    "down": "Down",
    "right": "Right",
}

SHORTCUT_KEY_CODES = {"Tab": 15, "a": 30, "l": 38, "c": 46, "v": 47}


def shortcut_arguments(keys: tuple[str, ...]) -> list[str]:
    # wtype assigns keycodes sequentially. Reserve slots with releases so
    # Chromium and GTK see the evdev keycodes they use for their shortcuts.
    slots = {SHORTCUT_KEY_CODES[key]: key for key in keys if key in SHORTCUT_KEY_CODES}
    padding = []
    for code in range(1, max(slots) + 1):
        padding.extend(("-p", slots.get(code, f"U{0x2800 + code:04X}")))
    return [*padding, *keys, "-s", "100"]


def rows(layer: str = "alpha", shifted: bool = False) -> list[list[Key]]:
    def letter(value: str) -> Key:
        return _text(value.upper() if shifted else value)

    if layer == "symbol":
        return [
            [_action("hide", "HIDE"), *map(_text, "!@#$%^&*()"), _action("delete", "DEL")],
            [
                _action("shift", "SHIFT", 3),
                *[_text(value) for value in ["[", "]", "{", "}", "<", ">", "'", "|", '"']],
                _action("enter", "ENTER", 3),
            ],
            [
                _action("layer", "ABC", value="alpha"),
                *map(_text, "?,."),
                _text(" ", "SPACE", 6),
                *map(_text, "_=+-"),
                _action("layer", "123", value="number"),
            ],
        ]

    if layer == "number":
        return [
            [_action("hide", "HIDE"), *map(_text, "1234567890"), _action("delete", "DEL")],
            [
                _action("shift", "SHIFT", 3),
                *[_text(value) for value in ["-", "/", ":", ";", "(", ")", "£", "&", "@"]],
                _action("enter", "ENTER", 3),
            ],
            [
                _action("layer", ".?", value="symbol"),
                *map(_text, "\\|~"),
                _text(" ", "SPACE", 6),
                _action("left", "←"),
                _action("up", "↑"),
                _action("down", "↓"),
                _action("right", "→"),
                _action("layer", "ABC", value="alpha"),
            ],
        ]

    return [
        [_action("hide", "HIDE"), *map(letter, "qwertyuiop"), _action("delete", "DEL")],
        [_action("shift", "SHIFT", 3), *map(letter, "asdfghjkl"), _action("enter", "ENTER", 3)],
        [
            _action("layer", "123", value="number"),
            *map(letter, "zxc"),
            _text(" ", "SPACE", 6),
            *map(letter, "vbnm"),
            _action("layer", ".?", value="symbol"),
        ],
    ]
