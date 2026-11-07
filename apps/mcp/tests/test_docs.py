"""The docs are tested: every ```python block runs, and every relative link points at a file.

Blocks in one page run in order in one namespace, so a page can build on its own earlier examples. File names in
the examples are placeholders that stand for real inputs.
"""

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent
DOCS = sorted((ROOT / "docs").rglob("*.md"))
PLACEHOLDERS = {
    "talk.wav": "tests/fixtures/speech/librispeech-6930-75918-0004.flac",
    "meeting.wav": "tests/fixtures/speech/librispeech-6930-75918-0004.flac",
    "photo.jpg": "tests/fixtures/moderator/sfw_beach.png",
}
BLOCK = re.compile(r"```python\n(.*?)```", re.S)


def blocks(page: Path) -> list[str]:
    return BLOCK.findall(page.read_text())


@pytest.mark.parametrize("page", [p for p in DOCS if blocks(p)], ids=lambda p: str(p.relative_to(ROOT)))
def test_every_example_runs(page, monkeypatch):
    monkeypatch.chdir(ROOT)
    namespace: dict = {}
    for number, code in enumerate(blocks(page), 1):
        for name, real in PLACEHOLDERS.items():
            code = code.replace(f'"{name}"', f'"{real}"')
        try:
            exec(compile(code, f"{page.name} block {number}", "exec"), namespace)
        except Exception as error:
            pytest.fail(f"{page.relative_to(ROOT)}, example {number}: {type(error).__name__}: {error}")


@pytest.mark.parametrize("page", DOCS, ids=lambda p: str(p.relative_to(ROOT)))
def test_every_link_points_at_a_file(page):
    for target in re.findall(r"\]\(([^)#]+?)(?:#[^)]*)?\)", page.read_text()):
        if target.startswith(("http://", "https://")):
            continue
        assert (page.parent / target).exists(), f"{page.relative_to(ROOT)} links to {target}, which does not exist"
