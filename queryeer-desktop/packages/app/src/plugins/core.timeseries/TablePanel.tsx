import type { TimeSeriesTable } from "@queryeer/api/plugin/TimeSeries";

const DEFAULT_MAX_ROWS = 20;

/** A cell as text: objects as JSON, nothing as empty. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** The latest table of a sample, replaced on each poll. */
export function TablePanel({ table, maxRows = DEFAULT_MAX_ROWS }: { table: TimeSeriesTable | undefined; maxRows?: number }): JSX.Element {
  if (!table || table.rows.length === 0) {
    return <div className="timeseries-table__empty">{table ? "No rows" : "No data yet"}</div>;
  }
  const rows = table.rows.slice(0, maxRows);
  return (
    <div className="timeseries-table">
      <table>
        <thead>
          <tr>
            {table.columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {table.columns.map((column, c) => {
                const text = cellText(row[c]);
                return (
                  <td key={column} title={text}>
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {table.rows.length > rows.length ? <div className="timeseries-table__more">{table.rows.length - rows.length} more</div> : null}
    </div>
  );
}
