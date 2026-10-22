# Oxide's deployment manifest as per-portal entries, schema 4 or 5. Mirrors oxideManifestGroups in
# packages/core/src/oxide: a schema 5 deployment lists its bridges, and each bridge reads as the
# deployment's fields plus its own. Load with `jq -L <this dir>` and `include "oxide_manifest";`.
def manifest_schema_ok: .schemaVersion == "4" or .schemaVersion == "5";

def manifest_entries:
  if .schemaVersion == "5"
  then [.deployments[]? | objects | . as $d | ($d.bridges // [])[] | objects | ($d | del(.bridges)) + .]
  else [.deployments[]? | objects]
  end;

def manifest_entry($portal):
  first(manifest_entries[] | select((.portal // "" | ascii_downcase) == ($portal | ascii_downcase))) // null;
