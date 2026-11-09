"""Delete named tests from Prettier-formatted Vitest files, then drop describes left empty.

  remove_tests.py <deletions.json> <removable.json>

deletions.json maps a test file path to a list of `it` titles (the last segment of the
"describe > it" name). Run from the package directory. Refuses to delete anything when a title is
not in removable.json (from analyze.py report): every deleted test must add no coverage.
Prints each title it cannot place: remove those by hand, usually `it.each` rows (edit the table)
or titles with escapes.
"""
import json, re, sys

IT = re.compile(r"\s*(it|test)(\.\w+)*(<.*?>)?\(")  # with type arguments, as in it.each<Row>(
COMMENT = re.compile(r"\s*(//|\*|/\*\*)")

deletions = json.load(open(sys.argv[1]))
removable = json.load(open(sys.argv[2]))
bad = [f"{p} :: {t}" for p, ts in deletions.items() for t in ts
       if t not in {n.split(" > ")[-1] for n in removable.get(p, [])}]
if bad:
    sys.exit("not coverage-redundant, nothing deleted:\n  " + "\n  ".join(bad))

for path, titles in deletions.items():
    lines = open(path).read().split("\n")
    for title in titles:
        hits = [i for i, l in enumerate(lines) if json.dumps(title, ensure_ascii=False) in l]
        if len(hits) != 1:
            print(f"MANUAL {path} :: {title} ({len(hits)} matches)")
            continue
        start = hits[0] if IT.match(lines[hits[0]]) else hits[0] - 1
        if not IT.match(lines[start]):
            print(f"MANUAL {path} :: {title} (no it( at its start)")
            continue
        indent = re.match(r"\s*", lines[start]).group(0)
        end = start + 1
        while not re.match(re.escape(indent) + r"(\}\)|\}, [\w_]+\)|\))$", lines[end]):
            end += 1
        while start > 0 and COMMENT.match(lines[start - 1]) and lines[start - 1].startswith(indent):
            start -= 1
        if lines[start - 1].strip() == "" and lines[end + 1].strip() in ("", "})"):
            start -= 1
        del lines[start:end + 1]

    i = 0
    while i < len(lines):
        if lines[i].startswith("describe("):
            j = i
            while j < len(lines) and not re.match(r"(describe\(.*\(\) => \{)?\}(, [\w_]+)?\)$", lines[j]):
                j += 1
            if j < len(lines) and not IT.search("\n".join(lines[i + 1:j + 1])):
                k = i
                while k > 0 and COMMENT.match(lines[k - 1]):
                    k -= 1
                end = j + 1 + (j + 1 < len(lines) and lines[j + 1] == "")
                print(f"emptied describe removed: {path} :: {lines[i]}")
                del lines[k:end]
                continue
        i += 1
    open(path, "w").write("\n".join(lines))
