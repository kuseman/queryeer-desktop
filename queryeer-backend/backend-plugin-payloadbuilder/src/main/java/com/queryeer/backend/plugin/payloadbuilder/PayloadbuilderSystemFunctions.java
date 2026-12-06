package com.queryeer.backend.plugin.payloadbuilder;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSupport;
import com.queryeer.backend.queryengine.sql.parser.SqlParseContext;

import se.kuseman.payloadbuilder.api.catalog.Catalog;
import se.kuseman.payloadbuilder.api.catalog.FunctionInfo;
import se.kuseman.payloadbuilder.api.catalog.FunctionInfo.FunctionType;
import se.kuseman.payloadbuilder.api.catalog.OptionInfo;
import se.kuseman.payloadbuilder.api.catalog.TableFunctionInfo;
import se.kuseman.payloadbuilder.api.execution.IExecutionContext;
import se.kuseman.payloadbuilder.core.catalog.CatalogRegistry;
import se.kuseman.payloadbuilder.core.execution.ExecutionContext;
import se.kuseman.payloadbuilder.core.execution.QuerySession;

/** The built-in functions of the Payloadbuilder system catalog (openjson, concat, ...), which are called without a catalog alias. */
final class PayloadbuilderSystemFunctions
{
    /** The system catalog. It is stateless, so one instance serves all requests. */
    static final Catalog SYSTEM_CATALOG = new CatalogRegistry().getSystemCatalog();

    private PayloadbuilderSystemFunctions()
    {
    }

    /** A context with a session that only knows the system catalog. */
    static IExecutionContext newExecutionContext()
    {
        return new ExecutionContext(new QuerySession(new CatalogRegistry(), Map.of()));
    }

    /** The built-in table function with provided name, or null. */
    static TableFunctionInfo tableFunction(String name)
    {
        return name == null ? null
                : SYSTEM_CATALOG.getTableFunction(name.toLowerCase(Locale.ROOT));
    }

    /** Completion items of the built-in functions that fit provided context: table functions in a table reference, scalar and aggregate functions in an expression. */
    static List<Map<String, Object>> completionItems(SqlParseContext context, SqlCompletionSupport.SqlCompleteCursor cursor, int replaceStartColumn)
    {
        boolean table = context == SqlParseContext.TABLE_REFERENCE;
        boolean scalar = context == SqlParseContext.COLUMN_REFERENCE;
        if (!table
                && !scalar)
        {
            return List.of();
        }
        Map<String, Object> replaceRange = Map.of("startLine", cursor.line(), "startColumn", replaceStartColumn, "endLine", cursor.line(), "endColumn", cursor.column());
        List<Map<String, Object>> result = new ArrayList<>();
        SYSTEM_CATALOG.getFunctions()
                .stream()
                .filter(f -> table ? f.getFunctionType() == FunctionType.TABLE
                        : f.getFunctionType() != FunctionType.TABLE
                                && f.getFunctionType() != FunctionType.OPERATOR)
                .sorted(Comparator.comparing(FunctionInfo::getName))
                .forEach(f ->
                {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("label", f.getName());
                    item.put("kind", "function");
                    item.put("detail", "Payloadbuilder built-in " + typeName(f.getFunctionType()) + " function");
                    item.put("documentation", markdown(f));
                    item.put("documentationFormat", "markdown");
                    item.put("insertText", f.getName() + "(${1})");
                    item.put("insertTextFormat", "snippet");
                    // After the catalog's own items
                    item.put("sortText", "1_" + f.getName());
                    item.put("source", Catalog.SYSTEM_CATALOG_ALIAS);
                    item.put("replaceRange", replaceRange);
                    result.add(item);
                });
        return result;
    }

    /** The tables of the system catalog ({@code sys#tables}) with descriptions. */
    private static final Map<String, String> SYSTEM_TABLES = systemTables();

    private static Map<String, String> systemTables()
    {
        Map<String, String> tables = new LinkedHashMap<>();
        tables.put("catalogs", "The registered catalogs: alias and name.");
        tables.put("functions", "The functions of the system catalog: name, type and description. `catalog#functions` lists a catalog's own.");
        tables.put("tables", "The temporary tables of the session: name, schema, indices and rows. `catalog#tables` lists a catalog's own.");
        tables.put("caches", "The caches of the session with size, hits and misses.");
        tables.put("cachekeys", "The keys of the session's caches with their expire time.");
        tables.put("variables", "The variables of the session and their values.");
        return tables;
    }

    /**
     * Completion items after {@code sys#}: the system tables and table functions in a table reference, the scalar and aggregate functions in an expression.
     */
    static List<Map<String, Object>> systemCatalogItems(SqlParseContext context, SqlCompletionSupport.SqlCompleteCursor cursor, int replaceStartColumn)
    {
        List<Map<String, Object>> result = new ArrayList<>();
        if (context == SqlParseContext.TABLE_REFERENCE)
        {
            Map<String, Object> replaceRange = Map.of("startLine", cursor.line(), "startColumn", replaceStartColumn, "endLine", cursor.line(), "endColumn", cursor.column());
            for (Map.Entry<String, String> table : SYSTEM_TABLES.entrySet())
            {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("label", table.getKey());
                item.put("kind", "table");
                item.put("detail", "Payloadbuilder system table");
                item.put("documentation", table.getValue());
                item.put("documentationFormat", "markdown");
                item.put("insertText", table.getKey());
                item.put("insertTextFormat", "plain");
                item.put("sortText", "0_" + table.getKey());
                item.put("source", Catalog.SYSTEM_CATALOG_ALIAS);
                item.put("replaceRange", replaceRange);
                result.add(item);
            }
        }
        result.addAll(completionItems(context, cursor, replaceStartColumn));
        return result;
    }

    /** Hover markdown of the built-in function named provided token, or null if there is none. */
    static String hoverMarkdown(String token)
    {
        if (token == null
                || token.isBlank()
                || token.indexOf('.') >= 0)
        {
            return null;
        }
        String name = token.toLowerCase(Locale.ROOT);
        return SYSTEM_CATALOG.getFunctions()
                .stream()
                .filter(f -> f.getName()
                        .equalsIgnoreCase(name))
                .findFirst()
                .map(PayloadbuilderSystemFunctions::markdown)
                .orElse(null);
    }

    private static String markdown(FunctionInfo function)
    {
        StringBuilder sb = new StringBuilder();
        sb.append("**")
                .append(function.getName())
                .append("** — built-in ")
                .append(typeName(function.getFunctionType()))
                .append(" function");
        String description = function.getDescription();
        if (description != null
                && !description.isBlank())
        {
            sb.append(System.lineSeparator())
                    .append(System.lineSeparator())
                    .append(description);
        }
        if (function instanceof TableFunctionInfo tableFunction)
        {
            List<OptionInfo> options;
            try
            {
                options = tableFunction.getOptions(newExecutionContext(), Catalog.SYSTEM_CATALOG_ALIAS, List.of(), List.of());
            }
            catch (RuntimeException e)
            {
                options = List.of();
            }
            if (!options.isEmpty())
            {
                sb.append(System.lineSeparator())
                        .append(System.lineSeparator())
                        .append("Options (`WITH (...)`):")
                        .append(System.lineSeparator());
                for (OptionInfo option : options)
                {
                    sb.append("- `")
                            .append(option.getName()
                                    .toDotDelimited())
                            .append('`');
                    String optionDescription = option.getDescription();
                    if (!optionDescription.isBlank())
                    {
                        int end = optionDescription.indexOf(". ");
                        sb.append(' ')
                                .append(end > 0 ? optionDescription.substring(0, end + 1)
                                        : optionDescription);
                    }
                    sb.append(System.lineSeparator());
                }
            }
        }
        return sb.toString()
                .strip();
    }

    private static String typeName(FunctionType type)
    {
        return switch (type)
        {
            case TABLE -> "table";
            case AGGREGATE -> "aggregate";
            case SCALAR_AGGREGATE -> "scalar/aggregate";
            case OPERATOR -> "operator";
            default -> "scalar";
        };
    }
}
