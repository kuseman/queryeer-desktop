package com.queryeer.backend.queryengine.jdbc;

import java.util.List;
import java.util.Map;

/** Optional JDBC-backed SQL editor services shared by query engine integrations. */
public interface JdbcSqlEditorServices
{
    default List<CompletionItem> complete(CompletionRequest request)
    {
        return List.of();
    }

    /**
     * Completes a value compared with a column ({@code WHERE status = |}, {@code status IN ('open', |)}), for example from the column's
     * {@link com.queryeer.backend.queryengine.jdbc.schema.JdbcAllowedValues allowed values}.
     *
     * @since 0.27.0
     */
    default List<CompletionItem> completeValues(ValueCompletionRequest request)
    {
        return List.of();
    }

    default Hover hover(HoverRequest request)
    {
        return null;
    }

    default Symbol symbolAtPosition(SymbolRequest request)
    {
        return null;
    }

    record CompletionRequest(String connectionId, String database, String text, String sqlContext, String prefix, int replaceStartColumn, int line, int column, int maxItems,
            Map<String, String> aliases)
    {
    }

    /**
     * What {@link #completeValues(ValueCompletionRequest)} is asked.
     *
     * @param columnReference The column as written, for example {@code o.status}, resolved with {@code aliases}
     * @param operator The operator in upper case: {@code =}, {@code <>}, {@code IN}, {@code NOT IN} ...
     * @param insideString True if the cursor is inside a string literal, insert the value without quotes then
     * @since 0.27.0
     */
    record ValueCompletionRequest(String connectionId, String database, String text, String columnReference, String operator, boolean insideString, String prefix, int replaceStartColumn, int line,
            int column, int maxItems, Map<String, String> aliases)
    {
    }

    record CompletionItem(String label, String kind, String detail, String documentation, String insertText, String insertTextFormat, String source)
    {
    }

    record HoverRequest(String connectionId, String database, String text, String sqlContext, String token, int line, int column, Map<String, String> aliases)
    {
    }

    record Hover(String markdown)
    {
    }

    record SymbolRequest(String connectionId, String database, String text, String sqlContext, String token, int line, int column, Map<String, String> aliases)
    {
    }

    record Symbol(String kind, String name, String fullName, String detail, Map<String, Object> attributes)
    {
    }
}
