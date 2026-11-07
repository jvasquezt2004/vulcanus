import json
from pathlib import Path

from vulcanus.models.redact import deterministic

# The corpus comes from the Desert Ant Labs SDK test suite: 1,362 texts with the spans the
# Python reference implementation finds in them, as (start, end, label).
CORPUS = json.loads((Path(__file__).parent / "fixtures" / "redact" / "deterministic_corpus.json").read_text())
ENABLED = {"EMAIL", "URL", "IP_ADDRESS", "CREDIT_CARD", "BANK_ACCOUNT", "GOVERNMENT_ID", "TAX_ID", "PASSPORT", "DRIVERS_LICENSE", "IMEI", "SSN", "ROUTING_NUMBER", "PHONE"}


def test_matches_the_reference_on_the_whole_corpus():
    failures = []
    for row in CORPUS:
        got = {(s.start, s.end, s.label) for s in deterministic.detect(row["text"], ENABLED)}
        want = {tuple(s) for s in row["py"]}
        if got != want:
            failures.append(f"{row['text']!r}: want {sorted(want)} got {sorted(got)}")
    assert len(CORPUS) > 1000
    assert not failures, f"{len(failures)} mismatches, e.g.\n" + "\n".join(failures[:5])
