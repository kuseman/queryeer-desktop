package com.queryeer.backend.queryengine.sql.parser;

import java.util.List;
import java.util.Objects;

/**
 * What the cursor is completing, beyond the clause of {@link SqlParseContext}: a table source option ({@code WITH (...)}) or a value compared with a column. Detected from tokens, so it works on
 * incomplete SQL. See {@link #detect(String, int, int)}.
 *
 * @since 0.27.0
 */
public sealed interface SqlCompletionSlot permits SqlCompletionSlot.TableOption, SqlCompletionSlot.PredicateValue
{
    /** Where a table source option is written. */
    enum OptionScope
    {
        /** {@code FROM tbl WITH (...)}, {@code FROM func() WITH (...)} */
        READ,
        /** {@code INSERT INTO tbl (cols) WITH (...)} */
        INSERT,
        /** {@code SELECT ... INTO tbl WITH (...)} */
        SELECT_INTO
    }

    /** Type of a literal option value. */
    enum LiteralType
    {
        STRING,
        NUMBER,
        BOOLEAN,
        NULL
    }

    /**
     * The table or function an option belongs to.
     *
     * @param catalogAlias The catalog alias written before {@code #}, or null when there is none
     * @param parts The name parts without quotes, for example {@code [dbo, customers]}. A temporary table is {@code [#temp]}.
     * @param function True if a table valued function call
     */
    record Target(String catalogAlias, List<String> parts, boolean function)
    {
        public Target
        {
            parts = List.copyOf(parts);
        }

        /** The parts joined by a dot. */
        public String name()
        {
            return String.join(".", parts);
        }
    }

    /**
     * An option already written with a literal value.
     *
     * @param name Option name, the parts joined by a dot, without quotes
     * @param value The value without quotes, or null for {@link LiteralType#NULL}
     */
    record WrittenOption(String name, String value, LiteralType type)
    {
    }

    /**
     * The cursor is in a {@code WITH (...)} option list of a table source.
     *
     * @param scope Where the option list is written
     * @param target The table or function, never null
     * @param optionName Null when completing an option name, otherwise the name of the option whose value is completed
     * @param insideString True if the cursor is inside a string literal (the value)
     * @param writtenOptions The other options in the list that have a literal value
     */
    record TableOption(OptionScope scope, Target target, String optionName, boolean insideString, List<WrittenOption> writtenOptions) implements SqlCompletionSlot
    {
        public TableOption
        {
            Objects.requireNonNull(scope, "scope");
            Objects.requireNonNull(target, "target");
            writtenOptions = List.copyOf(writtenOptions);
        }

        /** True if completing the value of {@link #optionName()}. */
        public boolean isValue()
        {
            return optionName != null;
        }
    }

    /**
     * The cursor is at a value compared with a column: {@code col = |}, {@code col IN ('a', |}.
     *
     * @param column The column reference as written, for example {@code o.status}
     * @param operator The operator in upper case, for example {@code =}, {@code <>}, {@code IN}, {@code NOT IN}
     * @param insideString True if the cursor is inside a string literal
     */
    record PredicateValue(String column, String operator, boolean insideString) implements SqlCompletionSlot
    {
    }

    /**
     * Detects the slot at the cursor.
     *
     * @param line cursor line (1-indexed)
     * @param column cursor column (1-indexed)
     * @return null when the cursor is not at a slot
     */
    static SqlCompletionSlot detect(String text, int line, int column)
    {
        return SqlSlotDetector.detect(text, line, column);
    }
}
