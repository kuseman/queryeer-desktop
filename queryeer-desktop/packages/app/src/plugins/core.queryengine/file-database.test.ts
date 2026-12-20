import { describe, expect, it } from "vitest";
import { FILE_DATABASE_METADATA_KEY, fileDatabase } from "@queryeer/api/queryengine/QueryEngineTypes";

describe("fileDatabase", () => {
  it("reads the generic database key", () => {
    expect(FILE_DATABASE_METADATA_KEY).toBe("core.queryengine.database");
    expect(fileDatabase({ metadata: { [FILE_DATABASE_METADATA_KEY]: "sales" } })).toBe("sales");
  });

  it("has no database without metadata, for an empty string, or for a value that isn't a string", () => {
    expect(fileDatabase({})).toBeUndefined();
    expect(fileDatabase({ metadata: { [FILE_DATABASE_METADATA_KEY]: "" } })).toBeUndefined();
    expect(fileDatabase({ metadata: { [FILE_DATABASE_METADATA_KEY]: 42 } })).toBeUndefined();
  });
});
