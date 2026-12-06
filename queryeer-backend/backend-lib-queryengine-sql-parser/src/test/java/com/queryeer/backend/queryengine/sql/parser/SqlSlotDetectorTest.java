package com.queryeer.backend.queryengine.sql.parser;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.LiteralType;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.OptionScope;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.PredicateValue;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.TableOption;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.Target;
import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot.WrittenOption;

class SqlSlotDetectorTest
{
    /** Detects at the position of {@code |} in provided text (single line or multi line). */
    private static SqlCompletionSlot detectAt(String textWithCursor)
    {
        int offset = textWithCursor.indexOf('|');
        String text = textWithCursor.substring(0, offset) + textWithCursor.substring(offset + 1);
        String beforeCursor = text.substring(0, offset);
        int line = (int) beforeCursor.chars()
                .filter(c -> c == '\n')
                .count() + 1;
        int column = offset - beforeCursor.lastIndexOf('\n');
        return SqlCompletionSlot.detect(text, line, column);
    }

    private static TableOption option(String textWithCursor)
    {
        return assertInstanceOf(TableOption.class, detectAt(textWithCursor));
    }

    @Test
    void optionNameOfFunction()
    {
        TableOption slot = option("SELECT * FROM openjson(@json) x WITH (|");
        assertEquals(OptionScope.READ, slot.scope());
        assertEquals(new Target(null, List.of("openjson"), true), slot.target());
        assertFalse(slot.isValue());
        assertEquals(List.of(), slot.writtenOptions());
    }

    @Test
    void optionNameWithPrefixAndWrittenOptions()
    {
        TableOption slot = option("SELECT * FROM openjson(@json) AS x WITH (jsonPath = '/a/b', batch_size = 100, unp|");
        assertEquals(new Target(null, List.of("openjson"), true), slot.target());
        assertFalse(slot.isValue());
        assertEquals(List.of(new WrittenOption("jsonPath", "/a/b", LiteralType.STRING), new WrittenOption("batch_size", "100", LiteralType.NUMBER)), slot.writtenOptions());
    }

    @Test
    void optionValueInsideString()
    {
        TableOption slot = option("SELECT * FROM openjson(@json) WITH (unpivot = 'en|')");
        assertEquals("unpivot", slot.optionName());
        assertTrue(slot.insideString());
    }

    @Test
    void optionValueAfterEquals()
    {
        TableOption slot = option("SELECT * FROM openjson(@json) WITH (unpivot = |, jsonPath = '/x')");
        assertEquals("unpivot", slot.optionName());
        assertFalse(slot.insideString());
        assertEquals(List.of(new WrittenOption("jsonPath", "/x", LiteralType.STRING)), slot.writtenOptions());
    }

    @Test
    void qualifiedOptionName()
    {
        TableOption slot = option("SELECT * FROM http#\"http://host/api\" x WITH (header.\"Accept\" = 'application/json', method = |");
        assertEquals(new Target("http", List.of("http://host/api"), false), slot.target());
        assertEquals("method", slot.optionName());
        assertEquals(List.of(new WrittenOption("header.Accept", "application/json", LiteralType.STRING)), slot.writtenOptions());
    }

    @Test
    void optionNamePrefixWithQualifier()
    {
        TableOption slot = option("SELECT * FROM http#query('http://x') WITH (header.Acc|");
        assertEquals(new Target("http", List.of("query"), true), slot.target());
        assertFalse(slot.isValue());
    }

    @Test
    void catalogTableWithAliasAndJoin()
    {
        TableOption slot = option("SELECT * FROM a x INNER JOIN jdbc#dbo.customers c WITH (tableHints = 'WITH(NOLOCK)', |) ON c.id = x.id");
        assertEquals(OptionScope.READ, slot.scope());
        assertEquals(new Target("jdbc", List.of("dbo", "customers"), false), slot.target());
        assertEquals(List.of(new WrittenOption("tableHints", "WITH(NOLOCK)", LiteralType.STRING)), slot.writtenOptions());
    }

    @Test
    void tableWithoutAlias()
    {
        TableOption slot = option("SELECT * FROM kafka#topic.orders WITH (|");
        assertEquals(new Target("kafka", List.of("topic", "orders"), false), slot.target());
    }

    @Test
    void selectIntoTemporaryTable()
    {
        TableOption slot = option("SELECT a, b INTO #temp WITH (|) FROM tbl");
        assertEquals(OptionScope.SELECT_INTO, slot.scope());
        assertEquals(new Target(null, List.of("#temp"), false), slot.target());
    }

    @Test
    void insertInto()
    {
        TableOption slot = option("INSERT INTO fs#\"/data/out.json\" (id, amount) WITH (format = 'json', |) SELECT 1, 2");
        assertEquals(OptionScope.INSERT, slot.scope());
        assertEquals(new Target("fs", List.of("/data/out.json"), false), slot.target());
    }

    @Test
    void multiLine()
    {
        TableOption slot = option("SELECT *\nFROM openjson(@json) x\nWITH\n(\n  jsonPath = '/a',\n  |\n)");
        assertEquals(new Target(null, List.of("openjson"), true), slot.target());
        assertEquals(1, slot.writtenOptions()
                .size());
    }

    @Test
    void expressionValuesAreNotWritten()
    {
        TableOption slot = option("SELECT * FROM openjson(@json) WITH (jsonPath = @path, unpivot = true, |");
        assertEquals(List.of(new WrittenOption("unpivot", "true", LiteralType.BOOLEAN)), slot.writtenOptions());
    }

    @Test
    void notAnOptionList()
    {
        assertNull(detectAt("SELECT * FROM tbl WHERE x IN (SELECT y FROM z WHERE |"));
        assertNull(detectAt("WITH cte AS (|"));
        assertNull(detectAt("SELECT * FROM (SELECT 1 a) x WITH (|"));
        assertNull(detectAt("SELECT count(|"));
    }

    @Test
    void predicateValue()
    {
        PredicateValue slot = assertInstanceOf(PredicateValue.class, detectAt("SELECT * FROM orders o WHERE o.status = |"));
        assertEquals("o.status", slot.column());
        assertEquals("=", slot.operator());
        assertFalse(slot.insideString());

        slot = assertInstanceOf(PredicateValue.class, detectAt("SELECT * FROM orders o WHERE o.status <> 'op|'"));
        assertEquals("<>", slot.operator());
        assertTrue(slot.insideString());

        slot = assertInstanceOf(PredicateValue.class, detectAt("SELECT * FROM orders WHERE status NOT IN ('open', |"));
        assertEquals("status", slot.column());
        assertEquals("NOT IN", slot.operator());

        slot = assertInstanceOf(PredicateValue.class, detectAt("SELECT * FROM a JOIN b ON b.type IN (|"));
        assertEquals("b.type", slot.column());
        assertEquals("IN", slot.operator());

        slot = assertInstanceOf(PredicateValue.class, detectAt("SELECT * FROM orders WHERE status = sh|"));
        assertEquals("status", slot.column());
    }

    @Test
    void notAPredicateValue()
    {
        assertNull(detectAt("SELECT * FROM orders WHERE |"));
        assertNull(detectAt("SELECT * FROM orders WHERE status IN (SELECT |"));
        assertNull(detectAt("SELECT a + |"));
    }
}
