package com.queryeer.backend.queryengine.sql.parser;

public enum SqlParseContext
{
    TABLE_REFERENCE,
    COLUMN_REFERENCE,
    PROCEDURE_CALL,
    /** An option name in a table source {@code WITH (...)} list, see {@link SqlCompletionSlot.TableOption}. @since 0.27.0 */
    TABLE_OPTION,
    /** An option value in a table source {@code WITH (...)} list, see {@link SqlCompletionSlot.TableOption}. @since 0.27.0 */
    TABLE_OPTION_VALUE,
    OTHER
}
