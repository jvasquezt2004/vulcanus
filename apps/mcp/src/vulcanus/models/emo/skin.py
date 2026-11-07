from __future__ import annotations

SKIN_TONES = {"light": 0x1F3FB, "medium_light": 0x1F3FC, "medium": 0x1F3FD, "medium_dark": 0x1F3FE, "dark": 0x1F3FF}

# emoji that can carry a skin-tone modifier (Unicode Emoji_Modifier_Base)
_BASES = (
    (0x261D, 0x261D), (0x26F9, 0x26F9), (0x270A, 0x270D), (0x1F385, 0x1F385), (0x1F3C2, 0x1F3C4),
    (0x1F3C7, 0x1F3C7), (0x1F3CA, 0x1F3CC), (0x1F442, 0x1F443), (0x1F446, 0x1F450), (0x1F466, 0x1F478),
    (0x1F47C, 0x1F47C), (0x1F481, 0x1F483), (0x1F485, 0x1F487), (0x1F48F, 0x1F48F), (0x1F491, 0x1F491),
    (0x1F4AA, 0x1F4AA), (0x1F574, 0x1F575), (0x1F57A, 0x1F57A), (0x1F590, 0x1F590), (0x1F595, 0x1F596),
    (0x1F645, 0x1F647), (0x1F64B, 0x1F64F), (0x1F6A3, 0x1F6A3), (0x1F6B4, 0x1F6B6), (0x1F6C0, 0x1F6C0),
    (0x1F6CC, 0x1F6CC), (0x1F90C, 0x1F90C), (0x1F918, 0x1F91F), (0x1F926, 0x1F926), (0x1F930, 0x1F939),
    (0x1F93D, 0x1F93E), (0x1F977, 0x1F977), (0x1F9B5, 0x1F9B6), (0x1F9B8, 0x1F9B9), (0x1F9CD, 0x1F9CF),
    (0x1F9D1, 0x1F9DD), (0x1FAF0, 0x1FAF8),
)  # fmt: skip


def _is_modifier(code: int) -> bool:
    return 0x1F3FB <= code <= 0x1F3FF


def _is_base(code: int) -> bool:
    return any(low <= code <= high for low, high in _BASES)


def apply_skin_tone(emoji: str, tone: str | None) -> str:
    """Give every skin-tone-capable emoji in `emoji` the requested tone, replacing any it has."""
    if tone is None:
        return emoji
    modifier = chr(SKIN_TONES[tone])
    out: list[str] = []
    i = 0
    while i < len(emoji):
        code = ord(emoji[i])
        if not _is_modifier(code):
            out.append(emoji[i])
            if _is_base(code):
                out.append(modifier)
                # swallow an existing modifier or variation selector that follows the base
                while i + 1 < len(emoji) and (_is_modifier(ord(emoji[i + 1])) or ord(emoji[i + 1]) == 0xFE0F):
                    i += 1
        i += 1
    return "".join(out)
