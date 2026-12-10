"""Stands in for `vulcanus-models redact-texts` in tests: JSON {"texts": [...]} on stdin, same output shape."""

import json
import sys

argv = sys.argv[1:]
if argv[0] == "--fail":
    print("redact-texts failed: model download refused", file=sys.stderr)
    sys.exit(1)
if argv[0] != "redact-texts":
    sys.exit(2)
texts = json.load(sys.stdin)["texts"]
print(json.dumps({"texts": [t.replace("Ana", "[GIVEN_NAME_1]") for t in texts]}))
