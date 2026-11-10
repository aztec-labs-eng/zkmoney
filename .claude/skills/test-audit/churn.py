"""How often each test file changes with the source it imports.

  churn.py <package dir>

For each test file: its commits (rename-following), the commits touching the source files it
imports, how many commits touched both, and both / source commits. A ratio near 1 over many
commits means the test changes as often as the code.
"""
import glob, os, re, subprocess, sys

os.chdir(sys.argv[1])
git = lambda *a: subprocess.run(["git", *a], capture_output=True, text=True).stdout


def commits(*paths, follow=False):
    return set(git("log", "--format=%H", *(["--follow"] if follow else []), "--", *paths).split())


rows = []
for f in sorted(glob.glob("test/**/*.test.ts*", recursive=True) + glob.glob("src/**/*.test.ts*", recursive=True)):
    deps = set()
    for m in re.findall(r'from "(\.[^"]*)"|import\("(\.[^"]*)"\)', open(f).read()):
        rel = m[0] or m[1]
        p = os.path.normpath(os.path.join(os.path.dirname(f), rel))
        base = re.sub(r"\.js$", "", p)  # "./x.js" and extensionless "./x" both name x.ts
        for cand in (p, base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx"):
            if os.path.isfile(cand) and "/test/" not in f"/{cand}" and ".test." not in cand:
                deps.add(cand)
    t = commits(f, follow=True)
    s = commits(*deps) if deps else set()
    both = t & s
    rows.append((f, len(t), len(s), len(both), len(both) / len(s) if s else 0.0))

print(f"{'test file':60} test  src both ratio")
for f, t, s, b, r in sorted(rows, key=lambda r: (-r[4], -r[2])):
    print(f"{f:60} {t:4} {s:4} {b:4}  {r:.2f}")
