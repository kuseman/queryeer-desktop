import { describe, expect, it } from "vitest";
import type { OutputContext } from "@queryeer/api/queryengine/OutputExtension";
import { resolveTextOutputFormatter } from "./formatters";

function makeContext(overrides: Partial<OutputContext>): OutputContext {
  return {
    state: "completed",
    resultSets: [],
    output: [],
    features: ["rows"],
    metrics: null,
    error: null,
    progress: null,
    fetchedRowCount: 0,
    executionStartedAtMs: null,
    textOutputFormat: "plain",
    rowsTargetPrimaryId: null,
    ...overrides,
    artifacts: overrides.artifacts ?? []
  };
}

describe("text output formatters", () => {
  it("formats failed output in plain formatter", () => {
    const formatter = resolveTextOutputFormatter("plain");
    const lines = formatter.format(
      makeContext({
        state: "failed",
        error: { code: "FAILED", message: "Something broke" }
      })
    );
    expect(lines).toEqual(["\x1b[31mSomething broke\x1b[0m"]);
  });

  it("preserves warning severity in plain output", () => {
    const formatter = resolveTextOutputFormatter("plain");
    const lines = formatter.format(
      makeContext({
        output: [{ severity: "warning", message: "Results were capped" }]
      })
    );

    expect(lines[0]).toBe("Warning: Results were capped");
  });

  it("shows failed message even when rows were streamed before failure", () => {
    const formatter = resolveTextOutputFormatter("plain");
    const lines = formatter.format(
      makeContext({
        state: "failed",
        resultSets: [
          {
            resultSetIndex: 0,
            schema: { columns: [{ name: "id", type: "int" }] },
            rows: [[1]],
            rowLimitExceeded: false
          }
        ],
        error: { code: "FAILED", message: "Rich backend failure details" }
      })
    );
    expect(lines).toEqual(["\x1b[31mRich backend failure details\x1b[0m"]);
  });

  it("includes editor link for failed errors with line details", () => {
    const formatter = resolveTextOutputFormatter("plain");
    const lines = formatter.format(
      makeContext({
        state: "failed",
        fileId: "file-1",
        error: { code: "FAILED", message: "Parse failed", details: { line: 4, column: 2 } }
      })
    );
    expect(lines[0]).toContain("[line 4, col 2]");
    expect(lines[0]).not.toContain("editor://open?");
  });

  it("formats rows in json formatter", () => {
    const formatter = resolveTextOutputFormatter("json");
    const lines = formatter.format(
      makeContext({
        resultSets: [
          {
            resultSetIndex: 0,
            schema: { columns: [{ name: "id", type: "int" }] },
            rows: [[1]],
            rowLimitExceeded: false
          }
        ],
        rowsTargetPrimaryId: "core.queryengine.output.text"
      })
    );
    expect(lines.join("\n")).toContain('"id": 1');
  });

  it("formats canonical JSON text in complex columns as structured JSON", () => {
    const formatter = resolveTextOutputFormatter("json");
    const lines = formatter.format(
      makeContext({
        state: "idle",
        resultSets: [
          {
            resultSetIndex: 0,
            schema: {
              columns: [
                { name: "codes", type: "array" },
                { name: "metadata", type: "object" },
                { name: "items", type: "table" },
                { name: "dynamic", type: "any" },
                { name: "dynamicScalar", type: "any" },
                { name: "literal", type: "string" }
              ]
            },
            rows: [['["RAS"]', '{"active":true}', '[{"id":1}]', '["adult"]', "adult", '["RAS"]']],
            rowLimitExceeded: false
          }
        ],
        rowsTargetPrimaryId: "core.queryengine.output.text"
      })
    );
    const parsed = JSON.parse(lines.join("\n"));

    expect(parsed[0].rows[0]).toEqual({
      codes: ["RAS"],
      metadata: { active: true },
      items: [{ id: 1 }],
      dynamic: ["adult"],
      dynamicScalar: "adult",
      literal: '["RAS"]'
    });
  });

  it("preserves invalid canonical JSON text in complex columns", () => {
    const formatter = resolveTextOutputFormatter("json");
    const content = formatter.formatFile([
      {
        resultSetIndex: 0,
        schema: { columns: [{ name: "codes", type: "array" }] },
        rows: [["[invalid"]],
        rowLimitExceeded: false
      }
    ]);

    expect(JSON.parse(content)[0].rows[0].codes).toBe("[invalid");
  });

  it("formats large-value cells as previews in json formatter", () => {
    const formatter = resolveTextOutputFormatter("json");
    const lines = formatter.format(
      makeContext({
        resultSets: [
          {
            resultSetIndex: 0,
            schema: { columns: [{ name: "payload", type: "string" }] },
            rows: [[{
              kind: "largeValue",
              logicalType: "json",
              byteLength: 5000,
              preview: "{\"a\":1}",
              ref: "ref-1",
              contentType: "application/json"
            }]],
            rowLimitExceeded: false
          }
        ],
        rowsTargetPrimaryId: "core.queryengine.output.text"
      })
    );
    const output = lines.join("\n");

    expect(output).toContain('"payload": "{\\"a\\":1}"');
    expect(output).not.toContain("ref-1");
  });

  it("formats rows in csv formatter", () => {
    const formatter = resolveTextOutputFormatter("csv");
    const lines = formatter.format(
      makeContext({
        resultSets: [
          {
            resultSetIndex: 0,
            schema: { columns: [{ name: "name", type: "string" }] },
            rows: [["alice"]],
            rowLimitExceeded: false
          }
        ],
        rowsTargetPrimaryId: "core.queryengine.output.text"
      })
    );
    expect(lines).toContain('"name"');
    expect(lines).toContain('"alice"');
  });

  it("shows no text when rows exist but result sets are hidden", () => {
    const formatter = resolveTextOutputFormatter("plain");
    const lines = formatter.format(
      makeContext({
        state: "completed",
        resultSets: [],
        metrics: { rowCount: 3 }
      })
    );
    expect(lines).toContain("Rows fetched: 3");
  });

  it("keeps status text plain while formatting only row payload", () => {
    const formatter = resolveTextOutputFormatter("json");
    const lines = formatter.format(
      makeContext({
        state: "running",
        progress: { message: "Running query..." },
        fetchedRowCount: 2,
        rowsTargetPrimaryId: "core.queryengine.output.text",
        resultSets: [
          {
            resultSetIndex: 0,
            schema: { columns: [{ name: "id", type: "int" }] },
            rows: [[1], [2]],
            rowLimitExceeded: false
          }
        ]
      })
    );

    expect(lines[0]).toBe("Running query...");
    expect(lines[1]).toBe("Rows fetched: 2");
    expect(lines.join("\n")).toContain('"id": 1');
  });

  it("does not prepend idle hint when rows already exist", () => {
    const formatter = resolveTextOutputFormatter("plain");
    const lines = formatter.format(
      makeContext({
        state: "idle",
        rowsTargetPrimaryId: "core.queryengine.output.text",
        resultSets: [
          {
            resultSetIndex: 0,
            schema: { columns: [{ name: "id", type: "int" }] },
            rows: [[1]],
            rowLimitExceeded: false
          }
        ]
      })
    );

    expect(lines[0]).toBe("Result set 1");
    expect(lines).not.toContain("Press F5 or click Run to execute a query.");
  });

  it("shows a result set's metadata under its heading in plain text", () => {
    const formatter = resolveTextOutputFormatter("plain");
    const lines = formatter.format(
      makeContext({
        state: "idle",
        rowsTargetPrimaryId: "core.queryengine.output.text",
        resultSets: [
          {
            resultSetIndex: 0,
            schema: { columns: [{ name: "id", type: "int" }] },
            rows: [[1]],
            rowLimitExceeded: false,
            metadata: { Connection: "Sales", Database: "orders" }
          }
        ]
      })
    );

    expect(lines.slice(0, 3)).toEqual(["Result set 1", "Connection: Sales   Database: orders", "id"]);
  });

  it("does not show idle hint when no rows exist", () => {
    const formatter = resolveTextOutputFormatter("plain");
    const lines = formatter.format(
      makeContext({
        state: "idle",
        resultSets: []
      })
    );

    expect(lines).toEqual([]);
  });

  describe("formatFile", () => {
    const resultSets = [
      {
        resultSetIndex: 0,
        schema: { columns: [{ name: "name", type: "string" as const }, { name: "age", type: "int" as const }] },
        rows: [["alice", 30], ["bob", 25]],
        rowLimitExceeded: false
      }
    ];

    it("csv formatFile produces CSV content without trailing blank lines", () => {
      const formatter = resolveTextOutputFormatter("csv");
      const content = formatter.formatFile(resultSets);
      expect(content).toBe('"name","age"\n"alice","30"\n"bob","25"');
    });

    it("json formatFile produces JSON content", () => {
      const formatter = resolveTextOutputFormatter("json");
      const content = formatter.formatFile(resultSets);
      const parsed = JSON.parse(content);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].rows).toEqual([
        { name: "alice", age: 30 },
        { name: "bob", age: 25 }
      ]);
    });

    it("json formatFile writes canonical array text as an array", () => {
      const formatter = resolveTextOutputFormatter("json");
      const content = formatter.formatFile([
        {
          resultSetIndex: 0,
          schema: { columns: [{ name: "codes", type: "array" as const }] },
          rows: [['["RAS"]']],
          rowLimitExceeded: false
        }
      ]);

      expect(JSON.parse(content)[0].rows[0].codes).toEqual(["RAS"]);
    });

    it("json formatFile writes large-value previews", () => {
      const formatter = resolveTextOutputFormatter("json");
      const content = formatter.formatFile([
        {
          resultSetIndex: 0,
          schema: { columns: [{ name: "payload", type: "string" as const }] },
          rows: [[{
            kind: "largeValue",
            logicalType: "text",
            byteLength: 5000,
            preview: "preview",
            ref: "ref-1",
            contentType: "text/plain"
          }]],
          rowLimitExceeded: false
        }
      ]);
      const parsed = JSON.parse(content);

      expect(parsed[0].rows[0].payload).toBe("preview");
      expect(content).not.toContain("ref-1");
    });

    it("plain formatFile produces plain text content", () => {
      const formatter = resolveTextOutputFormatter("plain");
      const content = formatter.formatFile(resultSets);
      expect(content).toContain("Result set 1");
      expect(content).toContain("name | age");
      expect(content).toContain("alice | 30");
      expect(content).toContain("bob | 25");
    });

    it("plain formatFile preserves formatted JSON and XML without CSV quoting", () => {
      const formatter = resolveTextOutputFormatter("plain");
      const content = formatter.formatFile([
        {
          resultSetIndex: 0,
          schema: { columns: [{ name: "payload", type: "string" as const }] },
          rows: [["{\n  \"id\": 1\n}"], ["<item id=\"1\">\n  <name>A</name>\n</item>"]],
          rowLimitExceeded: false
        }
      ]);

      expect(content).toBe([
        "Result set 1",
        "payload",
        "{",
        "  \"id\": 1",
        "}",
        "<item id=\"1\">",
        "  <name>A</name>",
        "</item>"
      ].join("\n"));
      expect(content).not.toContain('""id""');
      expect(content).not.toContain('"<item');
    });
  });

  describe("createFileWriter", () => {
    const sets = [
      {
        resultSetIndex: 0,
        schema: { columns: [{ name: "id", type: "int" as const }, { name: "tags", type: "array" as const }] },
        rows: [[1, '["a",{"b":[1,2]}]'], [2, null], [3, "[]"]],
        rowLimitExceeded: false
      },
      {
        resultSetIndex: 1,
        schema: { columns: [{ name: "empty", type: "string" as const }] },
        rows: [],
        rowLimitExceeded: false
      },
      {
        resultSetIndex: 2,
        schema: { columns: [{ name: "text", type: "string" as const }] },
        rows: [["x \"quoted\"\nline"]],
        rowLimitExceeded: false
      }
    ];

    /** Writes the sets in chunks of one row, the way rows stream in from the backend. */
    function writeInChunks(formatId: string, resultSets: typeof sets): string {
      const writer = resolveTextOutputFormatter(formatId).createFileWriter();
      let content = "";
      for (const set of resultSets) {
        content += writer.beginResultSet({ resultSetIndex: set.resultSetIndex, columns: set.schema.columns });
        for (const row of set.rows) content += writer.writeRows([row]);
      }
      return content + writer.end();
    }

    it("json writes exactly what one JSON.stringify of all result sets would", () => {
      const expected = JSON.stringify([
        { resultSetIndex: 0, rows: [{ id: 1, tags: ["a", { b: [1, 2] }] }, { id: 2, tags: null }, { id: 3, tags: [] }] },
        { resultSetIndex: 1, rows: [] },
        { resultSetIndex: 2, rows: [{ text: "x \"quoted\"\nline" }] }
      ], null, 2);
      expect(writeInChunks("json", sets)).toBe(expected);
      expect(writeInChunks("json", [])).toBe("[]");
    });

    it("csv chunked output matches one-shot formatting across result sets", () => {
      expect(writeInChunks("csv", sets)).toBe([
        '"id","tags"',
        '"1","[""a"",{""b"":[1,2]}]"',
        '"2","NULL"',
        '"3","[]"',
        '"empty"',
        '"text"',
        '"x ""quoted""\nline"'
      ].join("\n"));
      expect(writeInChunks("csv", sets)).toBe(resolveTextOutputFormatter("csv").formatFile(sets));
    });

    it("plain chunked output matches one-shot formatting across result sets", () => {
      expect(writeInChunks("plain", sets)).toBe([
        "Result set 1\nid | tags\n1 | [\"a\",{\"b\":[1,2]}]\n2 | NULL\n3 | []",
        "Result set 2\nempty",
        "Result set 3\ntext\nx \"quoted\"\nline"
      ].join("\n\n"));
      expect(writeInChunks("plain", sets)).toBe(resolveTextOutputFormatter("plain").formatFile(sets));
    });
  });
});
