package com.queryeer.backend.queryengine.sql.parser;

import static com.queryeer.backend.api.PayloadUtils.isBlank;

import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Stream;

import org.treesitter.TSNode;
import org.treesitter.TSParser;
import org.treesitter.TSPoint;
import org.treesitter.TSTree;
import org.treesitter.TreeSitterSql;

import com.queryeer.backend.api.PayloadMapper;
import com.queryeer.backend.api.parse.IncrementalParseSessionService;

/** Shared baseline SQL completion support used by query engine providers. */
public final class SqlCompletionSupport
{
    private static final List<String> SQL_KEYWORDS = List.of("SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "JOIN", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "OUTER JOIN", "ON", "INSERT",
            "UPDATE", "DELETE", "CREATE", "ALTER", "DROP", "WITH", "UNION", "DISTINCT", "LIMIT", "OFFSET", "AS", "AND", "OR", "NOT", "NULL", "IN", "EXISTS", "CASE", "WHEN", "THEN", "ELSE", "END");

    private SqlCompletionSupport()
    {
    }

    public static Object complete(PayloadMapper payloadMapper, IncrementalParseSessionService parseSessions, String engineId, String fallbackFileId, Object payload)
    {
        return complete(payloadMapper, parseSessions, engineId, fallbackFileId, payload, null);
    }

    public static Object complete(PayloadMapper payloadMapper, IncrementalParseSessionService parseSessions, String engineId, String fallbackFileId, Object payload,
            SemanticCompletionProvider semanticProvider)
    {
        SqlCompletePayload params = payloadMapper.convert(payload, SqlCompletePayload.class);
        SqlCompleteCursor cursor = params == null ? null
                : params.cursor();

        String fileId = isBlank(fallbackFileId) ? params == null ? null
                : params.fileId()
                : fallbackFileId;
        if (isBlank(fileId)
                || cursor == null
                || cursor.line() <= 0
                || cursor.column() <= 0)
        {
            return Map.of("items", List.of(), "isIncomplete", false, "context", Map.of("usedFallback", true));
        }

        String linePrefix = "";
        if (params.text() != null)
        {
            String[] lines = params.text()
                    .split("\\R", -1);
            if (cursor.line() <= lines.length)
            {
                String line = lines[cursor.line() - 1];
                int end = Math.max(0, Math.min(line.length(), cursor.column() - 1));
                linePrefix = line.substring(0, end);
            }
        }
        long requestedVersion = params.version() == null ? 0L
                : params.version();
        Long snapshotVersion = parseSessions.get(engineId, fileId)
                .map(s -> s.version())
                .orElse(null);
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("fileId", fileId);
        context.put("requestedVersion", requestedVersion);
        context.put("snapshotVersion", snapshotVersion);
        context.put("usedFallback", Boolean.FALSE);

        TSTree tree = null;
        SqlParseContext completionContext = SqlParseContext.OTHER;
        SqlCompletionSlot slot = null;
        if (!isBlank(params == null ? null
                : params.text()))
        {
            slot = SqlCompletionSlot.detect(params.text(), cursor.line(), cursor.column());
            if (slot instanceof SqlCompletionSlot.TableOption option)
            {
                completionContext = option.isValue() ? SqlParseContext.TABLE_OPTION_VALUE
                        : SqlParseContext.TABLE_OPTION;
            }
            else
            {
                tree = resolveTree(parseSessions, engineId, fileId, params.text());
                if (tree != null)
                {
                    completionContext = SqlContextDetector.detectContextInTree(tree, params.text(), cursor.line(), cursor.column());
                }
                if (completionContext != SqlParseContext.COLUMN_REFERENCE)
                {
                    // A predicate value is only meaningful where columns are
                    slot = null;
                }
            }
        }
        context.put("completionContext", completionContext.name());
        if (slot == null
                && params.trigger() != null
                && "'".equals(params.trigger()
                        .character()))
        {
            // A quote only triggers completion of option and predicate values, not of a string literal in general
            return Map.of("items", List.of(), "isIncomplete", false, "context", context);
        }

        int maxItems = params != null
                && params.limits() != null
                && params.limits()
                        .maxItems() != null ? Math.max(1, Math.min(500,
                                params.limits()
                                        .maxItems()))
                                : 100;
        String prefix = currentTokenPrefix(linePrefix);
        int replaceStartColumn = Math.max(1, cursor.column() - prefix.length());
        // Extract aliases scoped to the statement containing the cursor
        // (not the entire tree — prevents bleeding across statements)
        Map<String, String> aliases = (tree != null
                && completionContext == SqlParseContext.COLUMN_REFERENCE) ? extractAliases(tree, params.text(), cursor.line(), cursor.column())
                        : Map.of();
        List<Map<String, Object>> semanticItems = semanticProvider == null ? List.of()
                : semanticProvider.provide(new SemanticCompletionRequest(params, fileId, cursor, prefix, replaceStartColumn, maxItems, completionContext, aliases, slot));
        // Keywords make no sense in an option list or inside a string
        boolean keywords = completionContext != SqlParseContext.TABLE_OPTION
                && completionContext != SqlParseContext.TABLE_OPTION_VALUE
                && !(slot instanceof SqlCompletionSlot.PredicateValue value
                        && value.insideString());
        Set<String> seenLabels = new LinkedHashSet<>();
        List<Map<String, Object>> items = semanticItems.stream()
                .filter(item -> item != null
                        && item.get("label") instanceof String label
                        && !label.isBlank()
                        && seenLabels.add(label.toLowerCase()))
                .map(item -> withDefaultSortText(item, "0_" + Objects.toString(item.get("label"), "")))
                .limit(maxItems)
                .toList();
        List<Map<String, Object>> keywordItems = SQL_KEYWORDS.stream()
                .filter(keyword -> keywords)
                .filter(keyword -> prefix.isBlank()
                        || keyword.toLowerCase()
                                .startsWith(prefix.toLowerCase()))
                .filter(keyword -> seenLabels.add(keyword.toLowerCase()))
                .limit(Math.max(0, maxItems - items.size()))
                //@formatter:off
                .map(keyword -> Map.<String, Object>of(
                        "label", keyword,
                        "kind", "keyword",
                        "sortText", "9_" + keyword,
                        "insertText", keyword,
                        "insertTextFormat", "plain",
                        "source", "keyword",
                        "replaceRange",
                        Map.of(
                            "startLine", cursor.line(),
                            "startColumn", replaceStartColumn,
                            "endLine", cursor.line(),
                            "endColumn", cursor.column())))
                //@formatter:on
                .toList();
        items = Stream.concat(items.stream(), keywordItems.stream())
                .limit(maxItems)
                .toList();
        return Map.of("items", items, "isIncomplete", false, "context", context);
    }

    // -- Alias extraction --

    /**
     * The table aliases visible at the cursor, from FROM/JOIN clauses, parsed here. This is the entry point for other plugins: the parser's API carries no tree-sitter types, so tree-sitter stays
     * inside the JDBC engine.
     *
     * @param line cursor line (1-indexed)
     * @param column cursor column (1-indexed)
     * @return Map of alias → table name (as written in SQL, e.g. "schema.table" or just "table"). Unaliased tables are included with their own name as the alias key. Empty for a blank text.
     */
    public static Map<String, String> extractAliases(String text, int line, int column)
    {
        if (isBlank(text))
        {
            return Map.of();
        }
        return SqlRelationExtractor.extractAliases(text, line, column);
    }

    /** {@link #extractAliases(String, int, int)}, or nothing when the text did not parse. */
    static Map<String, String> extractAliases(TSTree tree, String text, int line, int column)
    {
        if (tree == null
                || isBlank(text))
        {
            return Map.of();
        }
        return SqlRelationExtractor.extractAliases(text, line, column);
    }

    private static TSTree resolveTree(IncrementalParseSessionService parseSessions, String engineId, String fileId, String text)
    {
        // Always parse the text fresh. The session tree can be stale if the
        // file.change notification hasn't arrived before sql.complete.
        if (!isBlank(text))
        {
            try (TSParser parser = new TSParser())
            {
                parser.setLanguage(new TreeSitterSql());
                return parser.parseString(null, text);
            }
        }
        return null;
    }

    private static String currentTokenPrefix(String linePrefix)
    {
        int start = linePrefix.length();
        while (start > 0)
        {
            char c = linePrefix.charAt(start - 1);
            if (Character.isLetterOrDigit(c)
                    || c == '_'
                    || c == '.')
            {
                start--;
                continue;
            }
            break;
        }
        return linePrefix.substring(start);
    }

    public record SqlCompletePayload(String fileId, Long version, String text, String connectionId, String database, Object engineState, SqlCompleteCursor cursor, SqlCompleteLimits limits,
            SqlCompleteTrigger trigger)
    {
        public SqlCompletePayload(String fileId, Long version, String text, String connectionId, String database, Object engineState, SqlCompleteCursor cursor, SqlCompleteLimits limits)
        {
            this(fileId, version, text, connectionId, database, engineState, cursor, limits, null);
        }
    }

    /** What triggered the completion: {@code kind} is invoke, triggerCharacter or retrigger. @since 0.27.0 */
    public record SqlCompleteTrigger(String kind, String character)
    {
    }

    public record SqlCompleteCursor(int line, int column)
    {
    }

    public record SqlCompleteLimits(Integer maxItems)
    {
    }

    /** Provides completion items from the engine's semantic knowledge (catalogs, schemas). */
    @FunctionalInterface
    public interface SemanticCompletionProvider
    {
        List<Map<String, Object>> provide(SemanticCompletionRequest request);
    }

    /**
     * What {@link SemanticCompletionProvider} is asked.
     *
     * @param prefix The text being completed (identifier characters and dots before the cursor)
     * @param replaceStartColumn Column where the prefix starts
     * @param context The clause at the cursor
     * @param aliases Table aliases of the statement, for {@link SqlParseContext#COLUMN_REFERENCE}
     * @param slot The option or predicate value at the cursor, or null. Set for {@link SqlParseContext#TABLE_OPTION}, {@link SqlParseContext#TABLE_OPTION_VALUE} and for a predicate value in
     * {@link SqlParseContext#COLUMN_REFERENCE}.
     * @since 0.27.0
     */
    public record SemanticCompletionRequest(SqlCompletePayload payload, String fileId, SqlCompleteCursor cursor, String prefix, int replaceStartColumn, int maxItems, SqlParseContext context,
            Map<String, String> aliases, SqlCompletionSlot slot)
    {
    }

    /**
     * Returns the SQL identifier text at the given 1-indexed cursor position, or {@code null} if none. Handles plain identifiers, quoted/bracketed identifiers, and qualified names (schema.table)
     *
     * <p>
     * Always parses {@code text} fresh; the session tree is not used here because tree-sitter-java node byte-position methods return 0 for nodes from a snapshot built on a different document version.
     */
    public static String identifierAtPosition(IncrementalParseSessionService parseSessions, String engineId, String fileId, String text, int line, int column)
    {
        if (line <= 0
                || column <= 0)
        {
            return null;
        }
        TSTree tree = resolveTree(parseSessions, engineId, fileId, text);
        if (tree == null)
        {
            return null;
        }
        // TSPoint is 0-indexed
        TSPoint pt = new TSPoint(line - 1, column - 1);
        TSNode node = tree.getRootNode()
                .getNamedDescendantForPointRange(pt, pt);
        if (node == null
                || node.isNull())
        {
            return null;
        }
        // Guard: if the deepest node's own text is not identifier-like (e.g. an ERROR
        // node spanning multiple tokens, or the cursor landed on whitespace), fall back
        // to raw-text scanning which is immune to tree-sitter byte-range issues.
        // Also fall back if the node or its parent contains catalog separator '#' —
        // tree-sitter may not span the full catalog.schema.table, so raw scan gives the complete name.
        int leafStart = node.getStartByte();
        int leafEnd = node.getEndByte();
        String leafText = leafEnd <= text.length() ? text.substring(leafStart, leafEnd)
                : "";
        boolean leafOrParentHasCatalogPrefix = leafText.contains("#");
        if (!leafOrParentHasCatalogPrefix
                && node.getParent() != null
                && !node.getParent()
                        .isNull())
        {
            int parentStart = node.getParent()
                    .getStartByte();
            int parentEnd = node.getParent()
                    .getEndByte();
            if (parentEnd <= text.length())
            {
                leafOrParentHasCatalogPrefix = text.substring(parentStart, parentEnd)
                        .contains("#");
            }
        }
        String rawIdentifier = identifierTextAtCursor(text, line, column);
        if (rawIdentifier != null
                && (rawIdentifier.contains(".")
                        || rawIdentifier.contains("#")))
        {
            return rawIdentifier;
        }
        if (leafEnd > text.length()
                || leafStart >= leafEnd
                || !isIdentifierText(leafText)
                || leafOrParentHasCatalogPrefix)
        {
            return identifierTextAtCursor(text, line, column);
        }
        // Walk up to the widest ancestor whose full text is still a single identifier
        // (no whitespace or structural chars). This captures qualified names like
        // schema.table where the leaf node is the table identifier but the parent
        // object_reference spans the whole qualified name.
        TSNode best = node;
        TSNode parent = node.getParent();
        while (parent != null
                && !parent.isNull())
        {
            // CSOFF
            int pStart = parent.getStartByte();
            int pEnd = parent.getEndByte();
            // CSON
            if (pEnd > text.length())
            {
                break;
            }
            if (!isIdentifierText(text.substring(pStart, pEnd)))
            {
                break;
            }
            best = parent;
            parent = parent.getParent();
        }
        int start = best.getStartByte();
        int end = best.getEndByte();
        if (start < 0
                || end > text.length()
                || start >= end)
        {
            return null;
        }
        String identifier = text.substring(start, end)
                .trim();
        if (identifier.startsWith(".")
                || identifier.endsWith("."))
        {
            return identifierTextAtCursor(text, line, column);
        }
        return identifier;
    }

    /**
     * Extracts the SQL identifier surrounding the 1-indexed cursor position using raw-text scanning, without relying on tree-sitter node byte ranges. Used as a fallback when the tree-sitter node is
     * an ERROR node (which can span multiple tokens) or has an unusable byte range.
     */
    private static String identifierTextAtCursor(String text, int line, int column)
    {
        if (isBlank(text)
                || line <= 0
                || column <= 0)
        {
            return null;
        }
        String[] lines = text.split("\\R", -1);
        if (line > lines.length)
        {
            return null;
        }
        String lineText = lines[line - 1];
        // col0 is the 0-indexed cursor position, clamped to line length
        int col0 = Math.min(column - 1, lineText.length());
        // If the cursor sits on a non-identifier character (e.g. whitespace between
        // two tokens) rather than at the end of the line, there is no identifier here.
        if (col0 < lineText.length()
                && !isIdentifierChar(lineText.charAt(col0)))
        {
            return null;
        }
        // Backward scan for the prefix (including catalog qualifier with #)
        int prefixStart = col0;
        while (prefixStart > 0)
        {
            char c = lineText.charAt(prefixStart - 1);
            if (isIdentifierChar(c)
                    || c == '.')
            {
                prefixStart--;
            }
            else
            {
                break;
            }
        }
        // Forward scan for the suffix (including schema.table with .)
        int suffixEnd = col0;
        while (suffixEnd < lineText.length())
        {
            char c = lineText.charAt(suffixEnd);
            if (isIdentifierChar(c)
                    || c == '.')
            {
                suffixEnd++;
            }
            else
            {
                break;
            }
        }
        if (prefixStart >= suffixEnd)
        {
            return null;
        }
        String identifier = lineText.substring(prefixStart, suffixEnd);
        return isIdentifierText(identifier) ? identifier
                : null;
    }

    /** Returns true if the string looks like a plain or qualified SQL identifier (no whitespace or structural chars). */
    private static boolean isIdentifierText(String s)
    {
        if (s == null
                || s.isBlank())
        {
            return false;
        }
        for (int i = 0; i < s.length(); i++)
        {
            if (!isIdentifierChar(s.charAt(i)))
            {
                return false;
            }
        }
        return true;
    }

    private static boolean isIdentifierChar(char c)
    {
        return Character.isLetterOrDigit(c)
                || c == '_'
                || c == '.'
                || c == '#'
                || c == '['
                || c == ']'
                || c == '"'
                || c == '`';
    }

    private static Map<String, Object> withDefaultSortText(Map<String, Object> item, String defaultSortText)
    {
        if (item.get("sortText") instanceof String sortText
                && !sortText.isBlank())
        {
            return item;
        }
        Map<String, Object> updated = new LinkedHashMap<>(item);
        updated.put("sortText", defaultSortText);
        return Map.copyOf(updated);
    }
}
