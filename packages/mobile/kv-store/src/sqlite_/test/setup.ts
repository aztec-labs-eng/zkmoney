import mock from "mock-require"
import Database from "better-sqlite3"

mock("react-native-nitro-sqlite", {
  open(name: string) {
    const db = new Database(name || ":memory:")
    return {
      exec(sql: string, params?: any[]) {
        if (params?.length) db.prepare(sql).run(...params)
        else db.exec(sql)
      },
      get(sql: string, params?: any[]) {
        return db.prepare(sql).get(...(params ?? []))
      },
      all(sql: string, params?: any[]) {
        return db.prepare(sql).all(...(params ?? []))
      },
      close() {
        db.close()
      },
    }
  },
})
