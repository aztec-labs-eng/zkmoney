import Database from "better-sqlite3"

export function open(name: string) {
  const db = new Database(name || ":memory:")
  return {
    exec(sql: string, params?: any[]) {
      const norm = (v: any) => (typeof v === "boolean" ? (v ? 1 : 0) : v)
      if (params?.length) (db.prepare(sql) as any).run(...params.map(norm))
      else db.exec(sql)
    },
    get(sql: string, params?: any[]) {
      const norm = (v: any) => (typeof v === "boolean" ? (v ? 1 : 0) : v)
      return (db.prepare(sql) as any).get(...(params ?? []).map(norm))
    },
    all(sql: string, params?: any[]) {
      const norm = (v: any) => (typeof v === "boolean" ? (v ? 1 : 0) : v)
      return (db.prepare(sql) as any).all(...(params ?? []).map(norm))
    },
    close() {
      db.close()
    },
  }
}
