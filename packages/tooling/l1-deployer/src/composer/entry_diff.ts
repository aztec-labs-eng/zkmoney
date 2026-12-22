type Json = Record<string, unknown>;

const ignoredFields = new Set(['gitSha', 'deployedAt', 'updatedAt', 'warnings', 'label', 'legacySource', 'revisions']);

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const hex = /^0x[0-9a-fA-F]*$/;

function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string' && hex.test(a) && hex.test(b)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

function bridgeId(value: unknown): string | undefined {
  return isObject(value) && typeof value.bridgeId === 'string' ? value.bridgeId : undefined;
}

function deletedFields(before: Json, after: Json): Json {
  const deleted: Json = {};
  for (const [name, value] of Object.entries(before)) {
    if (!(name in after)) {
      deleted[name] = value;
      continue;
    }
    const next = after[name];
    if (isObject(value) && isObject(next)) {
      const nested = deletedFields(value, next);
      if (Object.keys(nested).length) deleted[name] = nested;
    } else if (!same(value, next)) {
      deleted[name] = value;
    }
  }
  return deleted;
}

function deletedBridges(before: unknown[], after: unknown[]): unknown[] {
  const byId = new Map(after.flatMap(item => (bridgeId(item) === undefined ? [] : [[bridgeId(item)!, item]])));
  return before.flatMap((item, index) => {
    const id = bridgeId(item);
    const next = id === undefined ? after[index] : byId.get(id);
    if (!isObject(item) || !isObject(next)) return same(item, next) ? [] : [item];
    const fields = deletedFields(item, next);
    if (!Object.keys(fields).length) return [];
    return [{ ...(id === undefined ? {} : { bridgeId: id }), ...('key' in item ? { key: item.key } : {}), ...fields }];
  });
}

export function deletedEntryValues(before: object, after: object): Json {
  const relevant = (value: object) =>
    Object.fromEntries(Object.entries(value).filter(([name]) => !ignoredFields.has(name) && name !== 'bridges'));
  const deleted = deletedFields(relevant(before), relevant(after));
  const beforeBridges = (before as Json).bridges;
  const afterBridges = (after as Json).bridges;
  if (Array.isArray(beforeBridges)) {
    const bridges = deletedBridges(beforeBridges, Array.isArray(afterBridges) ? afterBridges : []);
    if (bridges.length) deleted.bridges = bridges;
  }
  return deleted;
}
