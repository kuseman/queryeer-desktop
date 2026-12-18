import type { QueryHistoryDateRange, QueryHistoryStatusFilter } from "./model";
import { connectionOptions } from "./model";
import { Select, TextField } from "../../renderer/components/Controls";
import { updateQueryHistoryFilter, useQueryHistoryEntries, useQueryHistoryViewState } from "./view-state";

/** The history's filters, in the sidebar while the Query History tab is active. */
export function QueryHistoryFilters() {
  const { filter, scopeFile, scopeFileName } = useQueryHistoryViewState();
  const { entries } = useQueryHistoryEntries();
  // The chosen connection stays an option when its runs are gone, else the dropdown would say Any while it filters
  const known = connectionOptions(entries);
  const connections = filter.connection && !known.includes(filter.connection) ? [...known, filter.connection] : known;

  return (
    <div className="qh-filters" aria-label="Query history filters">
      <label className="qh-filter">
        <span>Search SQL</span>
        <TextField
          type="search"
          size="small"
          value={filter.search}
          placeholder="Words in the query"
          onChange={(event) => updateQueryHistoryFilter({ search: event.target.value })}
        />
      </label>
      <fieldset className="qh-filter qh-filter-scope">
        <legend>Runs of</legend>
        <label>
          <input type="radio" name="qh-scope" checked={filter.scope === "all"} onChange={() => updateQueryHistoryFilter({ scope: "all" })} />
          All files
        </label>
        <label title={scopeFile ? undefined : "Open a query file first"}>
          <input
            type="radio"
            name="qh-scope"
            disabled={!scopeFile}
            checked={filter.scope === "file"}
            onChange={() => updateQueryHistoryFilter({ scope: "file" })}
          />
          {scopeFileName ? `This file (${scopeFileName})` : "This file"}
        </label>
      </fieldset>
      <label className="qh-filter">
        <span>Connection</span>
        <Select size="small" value={filter.connection} onChange={(event) => updateQueryHistoryFilter({ connection: event.target.value })}>
          <option value="">Any</option>
          {connections.map((connection) => <option key={connection} value={connection}>{connection}</option>)}
        </Select>
      </label>
      <label className="qh-filter">
        <span>Status</span>
        <Select size="small" value={filter.status} onChange={(event) => updateQueryHistoryFilter({ status: event.target.value as QueryHistoryStatusFilter })}>
          <option value="any">Any</option>
          <option value="completed">Completed</option>
          <option value="failed">Failed or cancelled</option>
        </Select>
      </label>
      <label className="qh-filter">
        <span>When</span>
        <Select size="small" value={filter.dateRange} onChange={(event) => updateQueryHistoryFilter({ dateRange: event.target.value as QueryHistoryDateRange })}>
          <option value="any">Any time</option>
          <option value="today">Today</option>
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
        </Select>
      </label>
      <label className="qh-filter qh-filter-check">
        <input type="checkbox" checked={filter.withPlanOnly} onChange={(event) => updateQueryHistoryFilter({ withPlanOnly: event.target.checked })} />
        Only runs with a plan
      </label>
    </div>
  );
}
