import { AztecSQLiteStore } from "./store.js"
import { describeAztecMap } from "../interfaces/map_test_suite.js"
import { describeAztecArray } from "../interfaces/array_test_suite.js"
import { describeAztecSet } from "../interfaces/set_test_suite.js"
import { describeAztecMultiMap } from "../interfaces/multi_map_test_suite.js"

describe("sqlite backend", () => {
  const getStore = async () => AztecSQLiteStore.open({} as any, undefined, true)

  describeAztecMap("AztecSQLiteStore map", getStore, true)
  describeAztecArray("AztecSQLiteStore array", getStore, true)
  describeAztecSet("AztecSQLiteStore set", getStore, true)
  describeAztecMultiMap("AztecSQLiteStore multimap", getStore, true)
})
