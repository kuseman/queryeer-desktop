package com.queryeer.backend.queryengine.sql.parser;

import static com.queryeer.backend.api.PayloadUtils.isBlank;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.LiteralType;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.OptionScope;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.Target;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.WrittenOption;

/** Token based detection of {@link SqlCompletionSlot}. */
final class SqlSlotDetector
{
    private static final Pattern NUMBER = Pattern.compile("[+-]?\\d+(\\.\\d+)?");
    private static final Set<String> COMPARISON_OPERATORS = Set.of("=", "<>", "!=", "<", ">", "<=", ">=");
    private static final Set<String> TABLE_SOURCE_KEYWORDS = Set.of("FROM", "JOIN", "APPLY");

    private SqlSlotDetector()
    {
    }

    static SqlCompletionSlot detect(String text, int line, int column)
    {
        if (isBlank(text))
        {
            return null;
        }
        SqlStatementRange range = SqlDocumentScanner.statementAtCursor(text, line, column);
        int cursor = range.cursorOffset();
        if (cursor < 0)
        {
            return null;
        }
        List<SqlToken> statement = SqlDocumentScanner.scan(text)
                .stream()
                .filter(range::contains)
                .filter(t -> t.type() != SqlTokenType.LINE_COMMENT
                        && t.type() != SqlTokenType.BLOCK_COMMENT)
                .toList();

        // Tokens strictly before the cursor. A string or word the cursor is in is what is being completed, not context.
        boolean insideString = false;
        List<SqlToken> before = new ArrayList<>();
        int afterIndex = statement.size();
        for (int i = 0; i < statement.size(); i++)
        {
            SqlToken token = statement.get(i);
            if (token.startOffset() >= cursor)
            {
                afterIndex = i;
                break;
            }
            if (token.type() == SqlTokenType.STRING
                    && isCursorInsideString(token, cursor))
            {
                insideString = true;
                afterIndex = i + 1;
                break;
            }
            if (token.endOffset() >= cursor
                    && (token.type() == SqlTokenType.WORD
                            || token.type() == SqlTokenType.QUOTED_IDENTIFIER
                            || token.type() == SqlTokenType.DOT))
            {
                // The prefix being typed, drop it and any qualifier parts before it (header.Acc)
                while (!before.isEmpty()
                        && adjacent(before.get(before.size() - 1), token)
                        && isNameToken(before.get(before.size() - 1)))
                {
                    token = before.remove(before.size() - 1);
                }
                afterIndex = i + 1;
                break;
            }
            before.add(token);
        }
        List<SqlToken> after = statement.subList(Math.min(afterIndex, statement.size()), statement.size());

        SqlCompletionSlot slot = detectTableOption(text, before, after, insideString);
        if (slot != null)
        {
            return slot;
        }
        return detectPredicateValue(before, insideString);
    }

    // -- Table option

    private static SqlCompletionSlot.TableOption detectTableOption(String text, List<SqlToken> before, List<SqlToken> after, boolean insideString)
    {
        int open = innermostOpenParen(before);
        if (open <= 0
                || !before.get(open - 1)
                        .wordEquals("WITH"))
        {
            return null;
        }
        TargetMatch target = resolveTarget(before, open - 2);
        if (target == null)
        {
            return null;
        }

        // Segments of the option list before the cursor
        List<List<SqlToken>> segments = splitByComma(before.subList(open + 1, before.size()));
        List<SqlToken> current = segments.remove(segments.size() - 1);
        int equals = indexOfOperator(current, "=");
        String optionName = equals < 0 ? null
                : nameOf(current.subList(0, equals));
        if (equals >= 0
                && optionName == null)
        {
            return null;
        }

        List<WrittenOption> written = new ArrayList<>();
        for (List<SqlToken> segment : segments)
        {
            addWrittenOption(text, segment, written);
        }
        // Options after the cursor, up to the end of the list
        List<SqlToken> rest = new ArrayList<>();
        int depth = 0;
        for (SqlToken token : after)
        {
            if (token.type() == SqlTokenType.OPEN_PAREN)
            {
                depth++;
            }
            else if (token.type() == SqlTokenType.CLOSE_PAREN)
            {
                if (depth == 0)
                {
                    break;
                }
                depth--;
            }
            rest.add(token);
        }
        List<List<SqlToken>> restSegments = splitByComma(rest);
        // The first one is the tail of the current option
        for (int i = 1; i < restSegments.size(); i++)
        {
            addWrittenOption(text, restSegments.get(i), written);
        }
        return new SqlCompletionSlot.TableOption(target.scope, target.target, optionName, insideString, written);
    }

    private record TargetMatch(OptionScope scope, Target target)
    {
    }

    /** Resolves the table source that ends at {@code end} (the token before WITH), skipping an alias. */
    private static TargetMatch resolveTarget(List<SqlToken> tokens, int end)
    {
        if (end < 0)
        {
            return null;
        }
        SqlToken last = tokens.get(end);
        if (last.type() == SqlTokenType.CLOSE_PAREN)
        {
            return resolveSource(tokens, end);
        }
        if (!isNamePart(last))
        {
            return null;
        }
        NameMatch name = readNameBackward(tokens, end);
        int prev = name.start - 1;
        if (prev < 0)
        {
            return null;
        }
        SqlToken prevToken = tokens.get(prev);
        if (prevToken.wordEquals("AS"))
        {
            // Alias
            return resolveSource(tokens, prev - 1);
        }
        if (isTableSourceStart(prevToken)
                || prevToken.wordEquals("INTO"))
        {
            // No alias, this is the table
            return resolveSource(tokens, end);
        }
        // Alias without AS
        return resolveSource(tokens, prev);
    }

    /** Resolves a table, function call or insert target that ends at {@code end}. */
    private static TargetMatch resolveSource(List<SqlToken> tokens, int end)
    {
        if (end < 0)
        {
            return null;
        }
        SqlToken last = tokens.get(end);
        if (last.type() == SqlTokenType.CLOSE_PAREN)
        {
            int open = matchingOpenParen(tokens, end);
            if (open <= 0
                    || !isNamePart(tokens.get(open - 1)))
            {
                // Derived table, no options to complete
                return null;
            }
            NameMatch name = readNameBackward(tokens, open - 1);
            SqlToken prev = name.start > 0 ? tokens.get(name.start - 1)
                    : null;
            if (prev != null
                    && prev.wordEquals("INTO"))
            {
                // INSERT INTO tbl (columns) WITH
                return new TargetMatch(OptionScope.INSERT, toTarget(name.parts, false));
            }
            if (prev != null
                    && !isTableSourceStart(prev))
            {
                return null;
            }
            return new TargetMatch(OptionScope.READ, toTarget(name.parts, true));
        }
        if (!isNamePart(last))
        {
            return null;
        }
        NameMatch name = readNameBackward(tokens, end);
        SqlToken prev = name.start > 0 ? tokens.get(name.start - 1)
                : null;
        if (prev == null)
        {
            return null;
        }
        if (prev.wordEquals("INTO"))
        {
            boolean insert = tokens.stream()
                    .limit(name.start)
                    .anyMatch(t -> t.wordEquals("INSERT"));
            return new TargetMatch(insert ? OptionScope.INSERT
                    : OptionScope.SELECT_INTO, toTarget(name.parts, false));
        }
        if (!isTableSourceStart(prev))
        {
            return null;
        }
        return new TargetMatch(OptionScope.READ, toTarget(name.parts, false));
    }

    private static boolean isTableSourceStart(SqlToken token)
    {
        return token.type() == SqlTokenType.COMMA
                || token.type() == SqlTokenType.WORD
                        && TABLE_SOURCE_KEYWORDS.contains(token.text()
                                .toUpperCase(Locale.ROOT));
    }

    private record NameMatch(int start, List<SqlToken> parts)
    {
    }

    /** Reads a dotted name that ends at {@code end}, backwards. A catalog prefix written as {@code alias#"quoted"} is two adjacent tokens. */
    private static NameMatch readNameBackward(List<SqlToken> tokens, int end)
    {
        List<SqlToken> parts = new ArrayList<>();
        int i = end;
        while (i >= 0
                && isNamePart(tokens.get(i)))
        {
            parts.add(0, tokens.get(i));
            // alias#"quoted"
            if (i > 0
                    && tokens.get(i)
                            .type() == SqlTokenType.QUOTED_IDENTIFIER
                    && tokens.get(i - 1)
                            .type() == SqlTokenType.WORD
                    && tokens.get(i - 1)
                            .text()
                            .endsWith("#")
                    && adjacent(tokens.get(i - 1), tokens.get(i)))
            {
                parts.add(0, tokens.get(i - 1));
                i--;
            }
            if (i > 1
                    && tokens.get(i - 1)
                            .type() == SqlTokenType.DOT
                    && isNamePart(tokens.get(i - 2)))
            {
                i -= 2;
                continue;
            }
            i--;
            break;
        }
        return new NameMatch(i + 1, parts);
    }

    private static Target toTarget(List<SqlToken> nameTokens, boolean function)
    {
        String catalogAlias = null;
        List<String> parts = new ArrayList<>();
        for (SqlToken token : nameTokens)
        {
            String value = token.text();
            if (parts.isEmpty()
                    && catalogAlias == null
                    && token.type() == SqlTokenType.WORD)
            {
                int sep = value.indexOf('#');
                if (sep > 0)
                {
                    catalogAlias = value.substring(0, sep);
                    value = value.substring(sep + 1);
                    if (value.isEmpty())
                    {
                        continue;
                    }
                }
            }
            parts.add(unquote(token.type(), value));
        }
        return new Target(catalogAlias, parts, function);
    }

    private static void addWrittenOption(String text, List<SqlToken> segment, List<WrittenOption> result)
    {
        int equals = indexOfOperator(segment, "=");
        if (equals <= 0
                || equals == segment.size() - 1)
        {
            return;
        }
        String name = nameOf(segment.subList(0, equals));
        if (name == null)
        {
            return;
        }
        String raw = text.substring(segment.get(equals + 1)
                .startOffset(),
                segment.get(segment.size() - 1)
                        .endOffset())
                .trim();
        WrittenOption option = literal(name, raw);
        if (option != null)
        {
            result.add(option);
        }
    }

    private static WrittenOption literal(String name, String raw)
    {
        if (raw.length() >= 2
                && raw.charAt(0) == '\''
                && isClosedString(raw))
        {
            return new WrittenOption(name, raw.substring(1, raw.length() - 1)
                    .replace("''", "'"), LiteralType.STRING);
        }
        if ("true".equalsIgnoreCase(raw)
                || "false".equalsIgnoreCase(raw))
        {
            return new WrittenOption(name, raw.toLowerCase(Locale.ROOT), LiteralType.BOOLEAN);
        }
        if ("null".equalsIgnoreCase(raw))
        {
            return new WrittenOption(name, null, LiteralType.NULL);
        }
        if (NUMBER.matcher(raw)
                .matches())
        {
            return new WrittenOption(name, raw, LiteralType.NUMBER);
        }
        // An expression, not known here
        return null;
    }

    /** The option name of provided tokens (parts and dots), or null if they are something else. */
    private static String nameOf(List<SqlToken> tokens)
    {
        if (tokens.isEmpty())
        {
            return null;
        }
        StringBuilder sb = new StringBuilder();
        boolean expectPart = true;
        for (SqlToken token : tokens)
        {
            if (expectPart
                    && isNamePart(token))
            {
                sb.append(unquote(token.type(), token.text()));
            }
            else if (!expectPart
                    && token.type() == SqlTokenType.DOT)
            {
                sb.append('.');
            }
            else
            {
                return null;
            }
            expectPart = !expectPart;
        }
        return expectPart ? null
                : sb.toString();
    }

    // -- Predicate value

    private static SqlCompletionSlot.PredicateValue detectPredicateValue(List<SqlToken> before, boolean insideString)
    {
        int end = before.size() - 1;
        if (end < 1)
        {
            return null;
        }
        // col IN ('a', | or col IN (|
        SqlToken last = before.get(end);
        if (last.type() == SqlTokenType.OPEN_PAREN
                || last.type() == SqlTokenType.COMMA)
        {
            int open = innermostOpenParen(before);
            if (open < 1)
            {
                return null;
            }
            // Only literals between ( and the cursor
            for (int i = open + 1; i <= end; i++)
            {
                SqlTokenType type = before.get(i)
                        .type();
                if (type != SqlTokenType.STRING
                        && type != SqlTokenType.COMMA
                        && type != SqlTokenType.OTHER
                        && type != SqlTokenType.DOT)
                {
                    return null;
                }
            }
            int in = open - 1;
            if (!before.get(in)
                    .wordEquals("IN"))
            {
                return null;
            }
            String operator = "IN";
            int columnEnd = in - 1;
            if (columnEnd >= 0
                    && before.get(columnEnd)
                            .wordEquals("NOT"))
            {
                operator = "NOT IN";
                columnEnd--;
            }
            String column = columnBackward(before, columnEnd);
            return column == null ? null
                    : new SqlCompletionSlot.PredicateValue(column, operator, insideString);
        }
        // col = | col <> |
        if (last.type() != SqlTokenType.OPERATOR)
        {
            return null;
        }
        int opStart = end;
        while (opStart > 0
                && before.get(opStart - 1)
                        .type() == SqlTokenType.OPERATOR
                && adjacent(before.get(opStart - 1), before.get(opStart)))
        {
            opStart--;
        }
        StringBuilder operator = new StringBuilder();
        for (int i = opStart; i <= end; i++)
        {
            operator.append(before.get(i)
                    .text());
        }
        if (!COMPARISON_OPERATORS.contains(operator.toString()))
        {
            return null;
        }
        String column = columnBackward(before, opStart - 1);
        return column == null ? null
                : new SqlCompletionSlot.PredicateValue(column, operator.toString(), insideString);
    }

    private static String columnBackward(List<SqlToken> tokens, int end)
    {
        if (end < 0
                || !isNamePart(tokens.get(end))
                || tokens.get(end)
                        .type() == SqlTokenType.WORD
                        && isKeyword(tokens.get(end)
                                .text()))
        {
            return null;
        }
        NameMatch name = readNameBackward(tokens, end);
        StringBuilder sb = new StringBuilder();
        for (SqlToken part : name.parts)
        {
            if (!sb.isEmpty())
            {
                sb.append('.');
            }
            sb.append(part.text());
        }
        return sb.toString();
    }

    private static boolean isKeyword(String word)
    {
        return switch (word.toUpperCase(Locale.ROOT))
        {
            case "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "ON", "HAVING", "WHEN", "THEN", "ELSE", "CASE", "IS", "NULL" -> true;
            default -> false;
        };
    }

    // -- Helpers

    private static boolean isCursorInsideString(SqlToken token, int cursor)
    {
        if (token.startOffset() >= cursor)
        {
            return false;
        }
        return isClosedString(token.text()) ? cursor < token.endOffset()
                : cursor <= token.endOffset();
    }

    /** True if provided string literal (starting with a quote) has its closing quote as the last char. */
    private static boolean isClosedString(String value)
    {
        int i = 1;
        while (i < value.length())
        {
            if (value.charAt(i) == '\'')
            {
                if (i + 1 < value.length()
                        && value.charAt(i + 1) == '\'')
                {
                    i += 2;
                    continue;
                }
                return i == value.length() - 1;
            }
            i++;
        }
        return false;
    }

    private static int innermostOpenParen(List<SqlToken> tokens)
    {
        Deque<Integer> stack = new ArrayDeque<>();
        for (int i = 0; i < tokens.size(); i++)
        {
            SqlTokenType type = tokens.get(i)
                    .type();
            if (type == SqlTokenType.OPEN_PAREN)
            {
                stack.push(i);
            }
            else if (type == SqlTokenType.CLOSE_PAREN
                    && !stack.isEmpty())
            {
                stack.pop();
            }
        }
        return stack.isEmpty() ? -1
                : stack.peek();
    }

    private static int matchingOpenParen(List<SqlToken> tokens, int close)
    {
        int depth = 0;
        for (int i = close; i >= 0; i--)
        {
            SqlTokenType type = tokens.get(i)
                    .type();
            if (type == SqlTokenType.CLOSE_PAREN)
            {
                depth++;
            }
            else if (type == SqlTokenType.OPEN_PAREN)
            {
                depth--;
                if (depth == 0)
                {
                    return i;
                }
            }
        }
        return -1;
    }

    private static List<List<SqlToken>> splitByComma(List<SqlToken> tokens)
    {
        List<List<SqlToken>> result = new ArrayList<>();
        List<SqlToken> current = new ArrayList<>();
        int depth = 0;
        for (SqlToken token : tokens)
        {
            if (token.type() == SqlTokenType.OPEN_PAREN)
            {
                depth++;
            }
            else if (token.type() == SqlTokenType.CLOSE_PAREN)
            {
                depth--;
            }
            else if (token.type() == SqlTokenType.COMMA
                    && depth == 0)
            {
                result.add(current);
                current = new ArrayList<>();
                continue;
            }
            current.add(token);
        }
        result.add(current);
        return result;
    }

    private static int indexOfOperator(List<SqlToken> tokens, String operator)
    {
        for (int i = 0; i < tokens.size(); i++)
        {
            SqlToken token = tokens.get(i);
            if (token.type() == SqlTokenType.OPERATOR
                    && token.text()
                            .equals(operator))
            {
                return i;
            }
        }
        return -1;
    }

    private static boolean isNamePart(SqlToken token)
    {
        return token.type() == SqlTokenType.WORD
                || token.type() == SqlTokenType.QUOTED_IDENTIFIER;
    }

    private static boolean isNameToken(SqlToken token)
    {
        return isNamePart(token)
                || token.type() == SqlTokenType.DOT;
    }

    private static boolean adjacent(SqlToken first, SqlToken second)
    {
        return first.endOffset() == second.startOffset();
    }

    private static String unquote(SqlTokenType type, String value)
    {
        if (type != SqlTokenType.QUOTED_IDENTIFIER
                || value.length() < 2)
        {
            return value;
        }
        char open = value.charAt(0);
        char close = open == '[' ? ']'
                : open;
        String inner = value.endsWith(String.valueOf(close)) ? value.substring(1, value.length() - 1)
                : value.substring(1);
        return inner.replace(String.valueOf(close) + close, String.valueOf(close));
    }
}
