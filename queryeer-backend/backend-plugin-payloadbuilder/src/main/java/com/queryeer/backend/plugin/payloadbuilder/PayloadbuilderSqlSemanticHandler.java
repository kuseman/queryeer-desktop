package com.queryeer.backend.plugin.payloadbuilder;

import static com.queryeer.backend.api.PayloadUtils.isBlank;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.queryeer.backend.api.PayloadMapper;
import com.queryeer.backend.api.parse.IncrementalParseSessionService;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogProviderContributor;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogSqlEditorServices;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSupport;
import com.queryeer.backend.queryengine.sql.parser.SqlContextDetector;
import com.queryeer.backend.queryengine.sql.parser.SqlHoverSupport;
import com.queryeer.backend.queryengine.sql.parser.SqlParseContext;

import se.kuseman.payloadbuilder.api.catalog.Catalog;
import se.kuseman.payloadbuilder.api.catalog.OptionInfo;
import se.kuseman.payloadbuilder.api.catalog.ResolvedType;
import se.kuseman.payloadbuilder.api.execution.IExecutionContext;
import se.kuseman.payloadbuilder.api.execution.ValueVector;
import se.kuseman.payloadbuilder.core.cache.InMemoryGenericCache;
import se.kuseman.payloadbuilder.core.catalog.CatalogRegistry;
import se.kuseman.payloadbuilder.core.execution.ExecutionContext;
import se.kuseman.payloadbuilder.core.execution.QuerySession;

/** Handles Payloadbuilder SQL semantic operations against opted-in catalog editor services. */
final class PayloadbuilderSqlSemanticHandler
{
    private static final String CATALOG_PREFIX_SEPARATOR = "#";
    private static final InMemoryGenericCache GENERIC_CACHE = new InMemoryGenericCache("PayloadbuilderSqlEditorServices", true);

    private final PayloadMapper payloadMapper;
    private final IncrementalParseSessionService parseSessions;
    private final String engineId;
    private final PayloadbuilderCatalogProviderRegistry catalogProviders;

    PayloadbuilderSqlSemanticHandler(PayloadMapper payloadMapper, IncrementalParseSessionService parseSessions, String engineId, PayloadbuilderCatalogProviderRegistry catalogProviders)
    {
        this.payloadMapper = payloadMapper;
        this.parseSessions = parseSessions;
        this.engineId = engineId;
        this.catalogProviders = catalogProviders;
    }

    Object complete(String fileId, Object payload)
    {
        return SqlCompletionSupport.complete(payloadMapper, parseSessions, engineId, fileId, payload, this::semanticCompletions);
    }

    Object hover(String fileId, Object payload)
    {
        return SqlHoverSupport.hover(payloadMapper, parseSessions, engineId, fileId, payload, this::semanticHover);
    }

    Object symbolAtPosition(String fileId, Object payload)
    {
        SqlSymbolAtPositionPayload params = payloadMapper.convert(payload, SqlSymbolAtPositionPayload.class);
        if (params == null
                || params.cursor() == null)
        {
            return null;
        }
        String effectiveFileId = isBlank(fileId) ? params.fileId()
                : fileId;
        String token = SqlCompletionSupport.identifierAtPosition(parseSessions, engineId, effectiveFileId, params.text(), params.cursor()
                .line(),
                params.cursor()
                        .column());
        if (token == null)
        {
            return null;
        }

        // Text-based parser API: tree-sitter stays inside the JDBC engine
        SqlParseContext context = SqlContextDetector.detectContext(params.text(), params.cursor()
                .line(),
                params.cursor()
                        .column());
        Map<String, String> aliases = !isBlank(params.text())
                && context != SqlParseContext.OTHER
                        ? SqlCompletionSupport.extractAliases(params.text(), params.cursor()
                                .line(),
                                params.cursor()
                                        .column())
                        : Map.of();

        PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state = parseEngineState(params.engineState());
        CatalogRuntime resolved = resolveCatalogAndRuntime(token, aliases, state);
        if (resolved != null)
        {
            String normalizedToken = normalizeToken(token, resolved.catalogAlias);
            PayloadbuilderCatalogSqlEditorServices.Symbol symbol = resolved.runtime.tools()
                    .symbolAtPosition(new PayloadbuilderCatalogSqlEditorServices.SymbolRequest(resolved.catalogAlias, resolved.runtime.instance()
                            .catalogId(), state.defaultCatalogAlias(),
                            resolved.runtime.instance()
                                    .properties(),
                            resolved.runtime.catalog(), resolved.runtime.session(), resolved.runtime.executionContext(), params.text(), context.name(), normalizedToken, params.cursor()
                                    .line(),
                            params.cursor()
                                    .column(),
                            aliases));
            if (symbol != null)
            {
                return toSymbolMap(symbol);
            }
        }
        return null;
    }

    private List<Map<String, Object>> semanticCompletions(SqlCompletionSupport.SemanticCompletionRequest request)
    {
        SqlParseContext context = request.context();
        if (context == SqlParseContext.OTHER)
        {
            return List.of();
        }
        SqlCompletionSupport.SqlCompletePayload payload = request.payload();
        SqlCompletionSupport.SqlCompleteCursor cursor = request.cursor();
        String prefix = request.prefix();
        int replaceStartColumn = request.replaceStartColumn();
        int maxItems = request.maxItems();
        Map<String, String> aliases = request.aliases();
        PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state = parseEngineState(payload == null ? null
                : payload.engineState());

        if (request.slot() instanceof SqlCompletionSlot.TableOption option)
        {
            return completeOptions(option, state, cursor, replaceStartColumn, maxItems);
        }

        String text = payload == null ? null
                : payload.text();
        String catalogAlias = extractCatalogAlias(prefix);
        boolean typedCatalogPrefix = catalogAlias != null;
        String normalizedPrefix = prefix;
        int normalizedReplaceStartColumn = replaceStartColumn;
        if (typedCatalogPrefix)
        {
            int sep = prefix.indexOf(CATALOG_PREFIX_SEPARATOR);
            normalizedPrefix = prefix.substring(sep + 1);
            normalizedReplaceStartColumn = replaceStartColumn + sep + 1;
        }
        // The prefix stops at '#', so "http#|" has an empty prefix with the alias written before it. A written alias wins over
        // the catalogs of the statement's other tables.
        String aliasBeforeToken = typedCatalogPrefix ? null
                : findCatalogAliasBeforeCurrentToken(text, cursor.line(), replaceStartColumn);
        boolean catalogQualified = typedCatalogPrefix
                || aliasBeforeToken != null;
        if (catalogAlias == null)
        {
            catalogAlias = aliasBeforeToken;
        }
        if (catalogQualified
                && Catalog.SYSTEM_CATALOG_ALIAS.equalsIgnoreCase(catalogAlias)
                && request.slot() == null)
        {
            // sys#: the system catalog's tables and functions
            return PayloadbuilderSystemFunctions.systemCatalogItems(context, cursor, normalizedReplaceStartColumn)
                    .stream()
                    .limit(maxItems)
                    .toList();
        }
        if (catalogAlias == null)
        {
            catalogAlias = findCatalogAliasByAliasReference(prefix, aliases);
        }
        if (catalogAlias == null)
        {
            catalogAlias = findCatalogAliasByCurrentRelations(aliases);
        }
        if (catalogAlias == null)
        {
            catalogAlias = state.defaultCatalogAlias();
        }
        List<Map<String, Object>> result = new ArrayList<>();
        ToolRuntime runtime = catalogAlias == null ? null
                : findRuntimeByAlias(toolRuntimes(state), catalogAlias);

        if (request.slot() instanceof SqlCompletionSlot.PredicateValue value)
        {
            // A predicate value: the column's catalog decides, by the table alias in the column reference first
            String valueCatalogAlias = findCatalogAliasByAliasReference(value.column(), aliases);
            ToolRuntime valueRuntime = valueCatalogAlias == null ? runtime
                    : findRuntimeByAlias(toolRuntimes(state), valueCatalogAlias);
            if (valueRuntime != null)
            {
                String alias = valueRuntime.instance()
                        .alias();
                List<PayloadbuilderCatalogSqlEditorServices.CompletionItem> items = valueRuntime.tools()
                        .completeValues(new PayloadbuilderCatalogSqlEditorServices.ValueCompletionRequest(alias, valueRuntime.instance()
                                .catalogId(), state.defaultCatalogAlias(),
                                valueRuntime.instance()
                                        .properties(),
                                valueRuntime.catalog(), valueRuntime.session(), valueRuntime.executionContext(), text, value.column(), value.operator(), value.insideString(), prefix,
                                replaceStartColumn, cursor.line(), cursor.column(), maxItems, aliases));
                addCompletionItems(result, items, cursor, replaceStartColumn);
            }
            if (value.insideString())
            {
                // Columns and functions make no sense inside a string
                return result.stream()
                        .limit(maxItems)
                        .toList();
            }
        }

        if (runtime != null)
        {
            List<PayloadbuilderCatalogSqlEditorServices.CompletionItem> items = runtime.tools()
                    .complete(new PayloadbuilderCatalogSqlEditorServices.CompletionRequest(catalogAlias, runtime.instance()
                            .catalogId(), state.defaultCatalogAlias(),
                            runtime.instance()
                                    .properties(),
                            runtime.catalog(), runtime.session(), runtime.executionContext(), text, context.name(), normalizedPrefix, normalizedReplaceStartColumn, cursor.line(), cursor.column(),
                            maxItems, aliases));
            addCompletionItems(result, items, cursor, normalizedReplaceStartColumn);
        }
        if (!catalogQualified
                && prefix.indexOf('.') < 0)
        {
            // Built-in functions of the system catalog (openjson, concat, ...) are called without a catalog alias
            result.addAll(PayloadbuilderSystemFunctions.completionItems(context, cursor, replaceStartColumn));
        }
        return result.stream()
                .limit(maxItems)
                .toList();
    }

    private static void addCompletionItems(List<Map<String, Object>> result, List<PayloadbuilderCatalogSqlEditorServices.CompletionItem> items, SqlCompletionSupport.SqlCompleteCursor cursor,
            int replaceStartColumn)
    {
        if (items == null)
        {
            return;
        }
        for (PayloadbuilderCatalogSqlEditorServices.CompletionItem item : items)
        {
            Map<String, Object> mapped = toCompletionMap(item, cursor, replaceStartColumn);
            if (!mapped.isEmpty())
            {
                result.add(mapped);
            }
        }
    }

    /** Completes an option name or value in a table source WITH list from the Payloadbuilder option declarations. */
    private List<Map<String, Object>> completeOptions(SqlCompletionSlot.TableOption option, PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state,
            SqlCompletionSupport.SqlCompleteCursor cursor, int replaceStartColumn, int maxItems)
    {
        OptionTarget target = resolveOptionTarget(option.target(), state);
        if (target == null)
        {
            return List.of();
        }
        List<OptionInfo> options = PayloadbuilderOptionSupport.options(target.catalog(), target.catalogAlias(), target.executionContext(), option);
        List<Map<String, Object>> items = option.isValue() ? PayloadbuilderOptionSupport.valueItems(options, option, target.catalogAlias())
                : PayloadbuilderOptionSupport.nameItems(options, option, target.catalogAlias());
        Map<String, Object> replaceRange = Map.of("startLine", cursor.line(), "startColumn", replaceStartColumn, "endLine", cursor.line(), "endColumn", cursor.column());
        List<Map<String, Object>> result = new ArrayList<>();
        for (Map<String, Object> item : items)
        {
            if (result.size() >= maxItems)
            {
                break;
            }
            Map<String, Object> withRange = new LinkedHashMap<>(item);
            withRange.put("replaceRange", replaceRange);
            result.add(withRange);
        }
        return result;
    }

    /** Hover of an option name or value in a table source WITH list, or null when the cursor is not at one. */
    private Map<String, Object> optionHover(SqlHoverSupport.SqlHoverPayload payload, SqlHoverSupport.SqlHoverCursor cursor, String token,
            PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state)
    {
        if (payload == null
                || isBlank(payload.text())
                || isBlank(token))
        {
            return null;
        }
        if (!(SqlCompletionSlot.detect(payload.text(), cursor.line(), cursor.column()) instanceof SqlCompletionSlot.TableOption option))
        {
            return null;
        }
        OptionTarget target = resolveOptionTarget(option.target(), state);
        if (target == null)
        {
            return null;
        }
        List<OptionInfo> options = PayloadbuilderOptionSupport.options(target.catalog(), target.catalogAlias(), target.executionContext(), option);
        OptionInfo info = PayloadbuilderOptionSupport.find(options, option.isValue() ? option.optionName()
                : token);
        if (info == null)
        {
            return null;
        }
        return markdownHover(PayloadbuilderOptionSupport.markdown(info));
    }

    private static Map<String, Object> markdownHover(String markdown)
    {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("contents", List.of(Map.of("value", markdown, "isTrusted", false)));
        return result;
    }

    /** The catalog an option target belongs to: the written alias, the system catalog for built-in functions and temporary tables, otherwise the default catalog. */
    private OptionTarget resolveOptionTarget(SqlCompletionSlot.Target target, PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state)
    {
        List<ToolRuntime> runtimes = toolRuntimes(state);
        String alias = target.catalogAlias();
        if (alias == null
                && (PayloadbuilderOptionSupport.isTemporaryTable(target)
                        || target.function()
                                && PayloadbuilderSystemFunctions.tableFunction(target.name()) != null))
        {
            IExecutionContext context = runtimes.isEmpty() ? PayloadbuilderSystemFunctions.newExecutionContext()
                    : runtimes.get(0)
                            .executionContext();
            return new OptionTarget(PayloadbuilderSystemFunctions.SYSTEM_CATALOG, Catalog.SYSTEM_CATALOG_ALIAS, context);
        }
        if (alias == null)
        {
            alias = state.defaultCatalogAlias();
        }
        if (alias == null)
        {
            return null;
        }
        ToolRuntime runtime = findRuntimeByAlias(runtimes, alias);
        return runtime == null ? null
                : new OptionTarget(runtime.catalog(), alias, runtime.executionContext());
    }

    private record OptionTarget(Catalog catalog, String catalogAlias, IExecutionContext executionContext)
    {
    }

    private static String findCatalogAliasBeforeCurrentToken(String text, int line, int replaceStartColumn)
    {
        if (isBlank(text)
                || line <= 0
                || replaceStartColumn <= 1)
        {
            return null;
        }
        String[] lines = text.split("\\R", -1);
        if (line > lines.length)
        {
            return null;
        }
        String currentLine = lines[line - 1];
        int tokenStartIndex = Math.max(0, Math.min(currentLine.length(), replaceStartColumn - 1));
        int separatorIndex = tokenStartIndex - 1;
        if (separatorIndex < 0
                || currentLine.charAt(separatorIndex) != CATALOG_PREFIX_SEPARATOR.charAt(0))
        {
            return null;
        }
        int aliasStart = separatorIndex;
        while (aliasStart > 0)
        {
            char c = currentLine.charAt(aliasStart - 1);
            if (Character.isLetterOrDigit(c)
                    || c == '_')
            {
                aliasStart--;
                continue;
            }
            break;
        }
        if (aliasStart == separatorIndex)
        {
            return null;
        }
        return currentLine.substring(aliasStart, separatorIndex);
    }

    private Map<String, Object> semanticHover(SqlHoverSupport.SqlHoverPayload payload, String fileId, SqlHoverSupport.SqlHoverCursor cursor, String token, SqlParseContext context,
            Map<String, String> aliases)
    {
        PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state = parseEngineState(payload == null ? null
                : payload.engineState());
        Map<String, Object> optionHover = optionHover(payload, cursor, token, state);
        if (optionHover != null)
        {
            return optionHover;
        }
        String catalogAlias = extractCatalogAlias(token);
        if (context == SqlParseContext.OTHER
                && catalogAlias == null)
        {
            return null;
        }
        CatalogRuntime resolved = resolveCatalogAndRuntime(token, aliases, state);
        if (resolved != null)
        {
            String normalizedToken = normalizeToken(token, resolved.catalogAlias);
            PayloadbuilderCatalogSqlEditorServices.Hover hover = resolved.runtime.tools()
                    .hover(new PayloadbuilderCatalogSqlEditorServices.HoverRequest(resolved.catalogAlias, resolved.runtime.instance()
                            .catalogId(), state.defaultCatalogAlias(),
                            resolved.runtime.instance()
                                    .properties(),
                            resolved.runtime.catalog(), resolved.runtime.session(), resolved.runtime.executionContext(), payload == null ? null
                                    : payload.text(),
                            context.name(), normalizedToken, cursor.line(), cursor.column(), aliases));
            if (hover != null
                    && !isBlank(hover.markdown()))
            {
                Map<String, Object> result = new LinkedHashMap<>();
                result.put("contents", List.of(Map.of("value", hover.markdown(), "isTrusted", false)));
                return result;
            }
        }
        if (catalogAlias == null)
        {
            String builtIn = PayloadbuilderSystemFunctions.hoverMarkdown(token);
            if (builtIn != null)
            {
                return markdownHover(builtIn);
            }
        }
        if (isEngineStateEmpty(state))
        {
            return noConnectionHover();
        }
        return null;
    }

    private CatalogRuntime resolveCatalogAndRuntime(String name, Map<String, String> aliases, PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state)
    {
        String catalogAlias = extractCatalogAlias(name);
        if (catalogAlias == null)
        {
            catalogAlias = findCatalogAliasByAliasReference(name, aliases);
        }
        if (catalogAlias == null)
        {
            catalogAlias = findCatalogAliasByCurrentRelations(aliases);
        }
        if (catalogAlias == null)
        {
            catalogAlias = state.defaultCatalogAlias();
        }
        if (catalogAlias == null)
        {
            return null;
        }
        ToolRuntime runtime = findRuntimeByAlias(toolRuntimes(state), catalogAlias);
        return runtime == null ? null
                : new CatalogRuntime(catalogAlias, runtime);
    }

    private static String normalizeToken(String token, String catalogAlias)
    {
        return token.startsWith(catalogAlias + CATALOG_PREFIX_SEPARATOR) ? token.substring(catalogAlias.length() + 1)
                : token;
    }

    /**
     * Extracts the catalog alias from a fully qualified name (e.g., "jdbc#sys.tables" → "jdbc"). Returns {@code null} if the name is not qualified with a catalog prefix.
     */
    private static String extractCatalogAlias(String qualifiedName)
    {
        if (isBlank(qualifiedName))
        {
            return null;
        }
        int separatorIndex = qualifiedName.indexOf(CATALOG_PREFIX_SEPARATOR);
        if (separatorIndex <= 0)
        {
            return null;
        }
        return qualifiedName.substring(0, separatorIndex);
    }

    /**
     * Finds the catalog alias by looking up a table alias in the aliases map. For example, if the user types "lp." (where lp is an alias for "jdbc#dbo.Article_ListPage"), this method looks up "lp" in
     * the aliases map, finds "jdbc#dbo.Article_ListPage", extracts "jdbc" as the catalog alias.
     */
    private static String findCatalogAliasByAliasReference(String prefix, Map<String, String> aliases)
    {
        if (isBlank(prefix)
                || aliases == null
                || aliases.isEmpty())
        {
            return null;
        }
        int dotIndex = prefix.indexOf('.');
        String aliasName = dotIndex > 0 ? prefix.substring(0, dotIndex)
                : prefix;
        String tableReference = aliases.get(aliasName);
        if (tableReference != null)
        {
            return extractCatalogAlias(tableReference);
        }
        return null;
    }

    private static String findCatalogAliasByCurrentRelations(Map<String, String> aliases)
    {
        if (aliases == null
                || aliases.isEmpty())
        {
            return null;
        }
        String catalogAlias = null;
        for (Map.Entry<String, String> entry : aliases.entrySet())
        {
            String candidate = extractCatalogAlias(entry.getValue());
            if (candidate == null)
            {
                candidate = extractCatalogAlias(entry.getKey());
            }
            if (candidate == null)
            {
                continue;
            }
            if (catalogAlias == null)
            {
                catalogAlias = candidate;
                continue;
            }
            if (!catalogAlias.equalsIgnoreCase(candidate))
            {
                return null;
            }
        }
        return catalogAlias;
    }

    private static boolean isEngineStateEmpty(PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state)
    {
        return state.defaultCatalogAlias() == null
                && state.instancesByAlias()
                        .isEmpty();
    }

    private static Map<String, Object> noConnectionHover()
    {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("contents", List.of(Map.of("value", "**No active connection**  \nOpen a security session to enable hover information.", "isTrusted", false)));
        return result;
    }

    private static ToolRuntime findRuntimeByAlias(List<ToolRuntime> runtimes, String alias)
    {
        for (ToolRuntime runtime : runtimes)
        {
            if (alias.equals(runtime.instance()
                    .alias()))
            {
                return runtime;
            }
        }
        return null;
    }

    private PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState parseEngineState(Object engineState)
    {
        try
        {
            return PayloadbuilderEngineStateSupport.parse(payloadMapper.convert(engineState, PayloadbuilderEngineState.class));
        }
        catch (RuntimeException e)
        {
            return new PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState(null, null, Map.of());
        }
    }

    private List<ToolRuntime> toolRuntimes(PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state)
    {
        if (state.instancesByAlias()
                .isEmpty())
        {
            return List.of();
        }

        List<ToolRuntime> result = new ArrayList<>();
        for (PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState.Instance instance : state.instancesByAlias()
                .values())
        {
            ToolRuntime runtime = createRuntime(instance, state);
            if (runtime != null)
            {
                result.add(runtime);
            }
        }
        return result;
    }

    private ToolRuntime createRuntime(PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState.Instance instance, PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state)
    {
        PayloadbuilderCatalogProviderContributor provider = catalogProviders.getCatalogProvider(instance.catalogId());
        if (provider == null)
        {
            return null;
        }
        PayloadbuilderCatalogSqlEditorServices tools = provider.editorServices();
        if (tools == null)
        {
            // Still a runtime: options are completed from the catalog itself
            tools = PayloadbuilderCatalogSqlEditorServices.NONE;
        }
        try
        {
            Catalog catalog = provider.createCatalog();
            if (catalog == null)
            {
                return null;
            }
            CatalogRegistry registry = new CatalogRegistry();
            registry.registerCatalog(instance.alias(), catalog);
            QuerySession session = new QuerySession(registry, Map.of());
            session.setGenericCache(GENERIC_CACHE);
            provider.injectProperties(session, instance.alias(), instance.properties());
            applyInputProperties(session, state);
            ExecutionContext executionContext = new ExecutionContext(session);
            return new ToolRuntime(instance, tools, catalog, session, executionContext);
        }
        catch (RuntimeException e)
        {
            return null;
        }
    }

    private static void applyInputProperties(QuerySession session, PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState state)
    {
        if (state.defaultCatalogAlias() != null)
        {
            session.setDefaultCatalogAlias(state.defaultCatalogAlias());
        }
        for (PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState.Instance instance : state.instancesByAlias()
                .values())
        {
            for (Map.Entry<String, Object> property : instance.properties()
                    .entrySet())
            {
                ValueVector vector = property.getValue() == null ? ValueVector.literalNull(ResolvedType.ANY, 1)
                        : ValueVector.literalAny(1, property.getValue());
                session.setCatalogProperty(instance.alias(), property.getKey(), vector);
            }
        }
    }

    private static Map<String, Object> toCompletionMap(PayloadbuilderCatalogSqlEditorServices.CompletionItem item, SqlCompletionSupport.SqlCompleteCursor cursor, int replaceStartColumn)
    {
        if (item == null
                || isBlank(item.label()))
        {
            return Map.of();
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("label", item.label());
        result.put("kind", isBlank(item.kind()) ? "text"
                : item.kind());
        putIfNotBlank(result, "detail", item.detail());
        putIfNotBlank(result, "documentation", item.documentation());
        result.put("insertText", isBlank(item.insertText()) ? item.label()
                : item.insertText());
        result.put("insertTextFormat", isBlank(item.insertTextFormat()) ? "plain"
                : item.insertTextFormat());
        putIfNotBlank(result, "source", item.source());
        result.put("replaceRange", Map.of("startLine", cursor.line(), "startColumn", replaceStartColumn, "endLine", cursor.line(), "endColumn", cursor.column()));
        return result;
    }

    private static Map<String, Object> toSymbolMap(PayloadbuilderCatalogSqlEditorServices.Symbol symbol)
    {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("kind", symbol.kind());
        result.put("name", symbol.name());
        result.put("fullName", symbol.fullName() == null ? symbol.name()
                : symbol.fullName());
        putIfNotBlank(result, "detail", symbol.detail());
        if (symbol.attributes() != null
                && !symbol.attributes()
                        .isEmpty())
        {
            result.put("attributes", symbol.attributes());
        }
        return result;
    }

    private static void putIfNotBlank(Map<String, Object> target, String key, String value)
    {
        if (!isBlank(value))
        {
            target.put(key, value);
        }
    }

    private record ToolRuntime(PayloadbuilderEngineStateSupport.PayloadbuilderCatalogState.Instance instance, PayloadbuilderCatalogSqlEditorServices tools, Catalog catalog, QuerySession session,
            ExecutionContext executionContext)
    {
    }

    private record CatalogRuntime(String catalogAlias, ToolRuntime runtime)
    {
    }

    private record SqlSymbolAtPositionPayload(String fileId, String text, SymbolCursor cursor, Object engineState)
    {
    }

    private record SymbolCursor(int line, int column)
    {
    }
}
