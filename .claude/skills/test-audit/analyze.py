"""Per-test coverage analysis over run-pertest.sh output.

  analyze.py report <out dir> <package dir> <review dir>
      Prints coverage per source file and the coverage-redundant tests per test file, and writes
      one review list per test file plus removable.json (the only tests remove_tests.py deletes)
      into <review dir>.
  analyze.py compare <before dir> <after dir>
      Prints covered bytes before and after, and any byte ranges the deletions lost. Exits 1 on a loss.

Coverage is V8 byte ranges of the transformed module, keyed by source path. A test is redundant
when other tests, or a file's setup and teardown, execute every byte it executes. The greedy pass
returns a jointly removable set. Both commands count the "(setup)" records; neither lists them.
"""
import bisect, collections, glob, json, os, sys

SETUP = "(setup)"


def segments(ranges):
    """Executed [start, end) segments. V8 ranges nest; the innermost range's count applies."""
    out, stack, pos = [], [], None

    def emit(a, b, c):
        if b > a and c > 0:
            out.append((a, b))

    for s, e, c in sorted(ranges, key=lambda r: (r[0], -r[1])):
        while stack and stack[-1][0] <= s:
            end, cnt = stack.pop()
            emit(pos, end, cnt)
            pos = end
        if stack:
            emit(pos, s, stack[-1][1])
        pos = s
        stack.append((e, c))
    while stack:
        end, cnt = stack.pop()
        emit(pos, end, cnt)
        pos = end
    return out


def load(d):
    return [json.loads(l) for f in sorted(glob.glob(f"{d}/*.jsonl")) for l in open(f)]


def covered_bytes(recs):
    u, length = collections.defaultdict(set), {}
    for r in recs:
        for sc in r["scripts"]:
            length[sc["url"]] = max(length.get(sc["url"], 0), max(e for _, e, _ in sc["r"]))
            for a, b in segments(sc["r"]):
                u[sc["url"]].update(range(a, b))
    return u, length


def report(out, pkg, review):
    recs = load(out)
    segs = []
    for r in recs:
        d = collections.defaultdict(list)
        for sc in r["scripts"]:  # a module loaded twice in one worker appears twice
            d[sc["url"]] += segments(sc["r"])
        segs.append(d)
    bounds = collections.defaultdict(set)
    for d in segs:
        for u, sg in d.items():
            for a, b in sg:
                bounds[u] |= {a, b}
    bnd = {u: sorted(b) for u, b in bounds.items()}

    def units(d):
        res = set()
        for u, sg in d.items():
            b = bnd[u]
            for a, e in sg:
                i = bisect.bisect_left(b, a)
                while i < len(b) - 1 and b[i] < e:
                    res.add((u, b[i]))
                    i += 1
        return res

    U = [units(d) for d in segs]
    count = collections.Counter(x for s in U for x in s)

    # Coverage per source file (bytes of the transformed module) and files no test loads.
    cov, length = covered_bytes(recs)
    print("coverage per source file (executed bytes of the transformed module):")
    for u in sorted(length, key=lambda u: len(cov[u]) / length[u]):
        print(f"  {100 * len(cov[u]) / length[u]:5.1f}%  {u}")
    loaded = set(length)
    src = [os.path.relpath(p, pkg) for p in glob.glob(f"{pkg}/src/**/*.ts", recursive=True)]
    never = sorted(p for p in src if p not in loaded and not p.endswith(".d.ts"))
    if never:
        print("never loaded by any test:\n  " + "\n  ".join(never))

    cnt, removed = collections.Counter(count), []
    tests = [i for i in range(len(recs)) if recs[i]["test"] != SETUP]
    order = sorted(tests, key=lambda i: (sum(count[x] == 1 for x in U[i]), len(U[i])))
    for i in order:
        if all(cnt[x] > 1 for x in U[i]):
            removed.append(i)
            for x in U[i]:
                cnt[x] -= 1

    key = lambda i: f'{recs[i]["file"]} :: {recs[i]["test"]}'
    tot = collections.Counter(recs[i]["file"] for i in tests)
    byfile = collections.defaultdict(list)
    for i in removed:
        dom = sorted((key(j) for j in range(len(recs)) if j != i and U[i] <= U[j]),
                     key=lambda k: (not k.startswith(recs[i]["file"]), k))
        byfile[recs[i]["file"]].append(
            f'- {recs[i]["test"]}\n    units={len(U[i])}; superset-covered by {len(dom)} tests, '
            f'e.g.: ' + " | ".join(dom[:4]))
    os.makedirs(review, exist_ok=True)
    removable = collections.defaultdict(list)
    for i in removed:
        removable[recs[i]["file"]].append(recs[i]["test"])
    json.dump(removable, open(f"{review}/removable.json", "w"), indent=1)
    print(f"\ntests: {len(tests)}; coverage-redundant (jointly removable): {len(removed)}")
    for f in sorted(tot, key=lambda f: -len(byfile[f])):
        print(f"  {len(byfile[f]):3}/{tot[f]:<3} {f}")
        if byfile[f]:
            open(f'{review}/{f.replace("/", "__")}.txt', "w").write("\n".join(byfile[f]) + "\n")


def compare(before, after):
    rb, ra = load(before), load(after)
    if not rb or not ra:
        sys.exit(f"no coverage records in {before if not rb else after}: the run measured nothing")
    b, _ = covered_bytes(rb)
    a, _ = covered_bytes(ra)
    n = lambda recs: sum(r["test"] != SETUP for r in recs)
    print(f"tests before {n(rb)}, after {n(ra)}")
    print(f"covered bytes before {sum(map(len, b.values()))}, after {sum(map(len, a.values()))}")
    lost_any = False
    for u in sorted(b):
        lost = sorted(b[u] - a.get(u, set()))
        if lost:
            lost_any = True
            print(f"LOST {u}: {len(lost)} bytes, first at offset {lost[0]}")
    sys.exit(1 if lost_any else 0)


if __name__ == "__main__":
    {"report": report, "compare": compare}[sys.argv[1]](*sys.argv[2:])
