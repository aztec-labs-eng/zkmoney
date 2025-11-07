too see what files cargo build is generating, run:

```
bb-swift % ps aux | grep -E 'clang|clang\+\+' | grep -v grep | awk '{print $2}' | xargs -I {} sh -c 'echo "PID {}: $(ps -p {} -o command | tail -1 | grep -oE "[^ ]+\.(cpp|c|cc|cxx)$")"'
```
