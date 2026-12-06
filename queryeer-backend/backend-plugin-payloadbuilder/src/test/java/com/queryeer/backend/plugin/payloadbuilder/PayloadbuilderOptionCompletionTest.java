package com.queryeer.backend.plugin.payloadbuilder;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import com.queryeer.backend.api.ConfigService;
import com.queryeer.backend.api.parse.IncrementalParseFunction;
import com.queryeer.backend.api.parse.IncrementalParseSessionService;
import com.queryeer.backend.core.JacksonPayloadMapper;

/** Completion and hover of table source options and built-in functions through {@code sql.complete} / {@code sql.hover}. */
class PayloadbuilderOptionCompletionTest
{
    private static final ConfigService NOOP_CONFIG = _ -> null;

    private final PayloadbuilderQueryEngineProvider provider = new PayloadbuilderQueryEngineProvider(NOOP_CONFIG, new JacksonPayloadMapper(), PayloadbuilderCatalogProviderRegistry.defaults(),
            Mockito.mock(IncrementalParseSessionService.class), Mockito.mock(IncrementalParseFunction.class));

    @Test
    void openjsonOptionNamesWithoutAnyCatalog()
    {
        List<Map<String, Object>> items = complete("SELECT * FROM openjson(@json) x WITH (|", Map.of());
        assertEquals(List.of("jsonPath", "unpivot", "unpivotKey", "batch_size", "forceNoIndex"), labels(items));
        Map<String, Object> unpivot = items.get(1);
        assertEquals("option", unpivot.get("kind"));
        assertEquals("unpivot = ", unpivot.get("insertText"));
        assertEquals("markdown", unpivot.get("documentationFormat"));
        String documentation = String.valueOf(unpivot.get("documentation"));
        assertTrue(documentation.contains("`entries`"), documentation);
        assertTrue(documentation.contains("Values:"), documentation);
    }

    @Test
    void writtenOptionsAreLeftOut()
    {
        List<String> labels = labels(complete("SELECT * FROM openjson(@json) x WITH (jsonPath = '/a', unp|", Map.of()));
        assertFalse(labels.contains("jsonPath"), labels.toString());
        assertTrue(labels.contains("unpivot"), labels.toString());
    }

    @Test
    void openjsonUnpivotValues()
    {
        List<Map<String, Object>> items = complete("SELECT * FROM openjson(@json) x WITH (unpivot = |", Map.of());
        assertEquals(List.of("values", "entries", "keyvalue"), labels(items));
        assertEquals("'entries'", items.get(1)
                .get("insertText"));
        assertEquals("value", items.get(1)
                .get("kind"));

        items = complete("SELECT * FROM openjson(@json) x WITH (unpivot = 'e|')", Map.of());
        assertEquals("entries", items.get(1)
                .get("insertText"));
    }

    @Test
    void httpForwardsTheOptionsOfTheFunctionThatReadsTheResponse()
    {
        Map<String, Object> engineState = Map.of("payloadbuilder", Map.of("catalogs", Map.of("http", Map.of("catalogId", "http", "properties", Map.of()))));

        List<String> labels = labels(complete("SELECT * FROM http#\"http://host/api\" x WITH (header.\"Accept\" = 'application/json', |", engineState));
        assertTrue(labels.containsAll(List.of("method", "querypattern", "jsonPath", "unpivot")), labels.toString());
        assertFalse(labels.contains("xmlPath"), labels.toString());

        // Without an Accept header the Accept option tells what it gives
        List<Map<String, Object>> items = complete("SELECT * FROM http#\"http://host/api\" x WITH (|", engineState);
        assertFalse(labels(items).contains("unpivot"), labels(items).toString());
        Map<String, Object> accept = items.stream()
                .filter(i -> "header.Accept".equals(i.get("label")))
                .findFirst()
                .orElseThrow();
        assertTrue(String.valueOf(accept.get("documentation"))
                .contains("`application/json` (`openjson`)"), String.valueOf(accept.get("documentation")));
    }

    @Test
    void temporaryTableSelectIntoOptions()
    {
        assertEquals(List.of("indices", "cachePrefix", "cacheTtl"), labels(complete("SELECT 1 a INTO #temp WITH (|", Map.of())));
    }

    @Test
    void builtInTableFunctionsAreCompletedInFrom()
    {
        List<Map<String, Object>> items = complete("SELECT * FROM |", Map.of());
        Map<String, Object> openjson = items.stream()
                .filter(i -> "openjson".equals(i.get("label")))
                .findFirst()
                .orElseThrow();
        assertEquals("function", openjson.get("kind"));
        assertEquals("openjson(${1})", openjson.get("insertText"));
        assertTrue(String.valueOf(openjson.get("documentation"))
                .contains("`unpivot`"));
        // Scalar functions are not table sources
        assertFalse(labels(items).contains("concat"));
    }

    @Test
    void builtInFunctionsAreNotCompletedAfterACatalogAlias()
    {
        Map<String, Object> engineState = Map.of("payloadbuilder", Map.of("catalogs", Map.of("http", Map.of("catalogId", "http", "properties", Map.of()))));

        for (String text : List.of("SELECT * FROM http#|", "SELECT * FROM http#qu|"))
        {
            List<String> labels = labels(complete(text, engineState));
            assertTrue(labels.contains("query"), text + " " + labels);
            assertFalse(labels.contains("openjson"), text + " " + labels);
        }
    }

    @Test
    void systemCatalogAliasCompletesItsTablesAndFunctions()
    {
        // No catalogs configured
        List<Map<String, Object>> items = complete("SELECT * FROM sys#|", Map.of());
        List<String> labels = labels(items);
        assertTrue(labels.containsAll(List.of("catalogs", "functions", "tables", "caches", "cachekeys", "variables", "openjson", "range")), labels.toString());
        assertFalse(labels.contains("concat"), labels.toString());
        assertEquals("table", items.get(0)
                .get("kind"));

        // A written sys# wins over the catalog of the statement's other tables
        Map<String, Object> engineState = Map.of("payloadbuilder", Map.of("catalogs", Map.of("http", Map.of("catalogId", "http", "properties", Map.of()))));
        labels = labels(complete("SELECT * FROM http#query('http://x') q CROSS APPLY sys#|", engineState));
        assertTrue(labels.contains("openjson"), labels.toString());
        assertFalse(labels.contains("query"), labels.toString());

        // Scalar functions in an expression
        labels = labels(complete("SELECT sys#con| FROM tbl", Map.of()));
        assertTrue(labels.contains("concat"), labels.toString());
        assertFalse(labels.contains("openjson"), labels.toString());
    }

    @SuppressWarnings("unchecked")
    @Test
    void hoverOfAnOption()
    {
        String text = "SELECT * FROM openjson(@json) x WITH (unpivot = 'entries')";
        Map<String, Object> result = (Map<String, Object>) provider.invoke("file-1", "sql.hover",
                Map.of("fileId", "file-1", "text", text, "engineState", Map.of(), "cursor", Map.of("line", 1, "column", text.indexOf("unpivot") + 3)));
        assertNotNull(result);
        String value = String.valueOf(((List<Map<String, Object>>) result.get("contents")).get(0)
                .get("value"));
        assertTrue(value.startsWith("**unpivot**"), value);
    }

    @SuppressWarnings("unchecked")
    @Test
    void hoverOfABuiltInFunction()
    {
        String text = "SELECT * FROM openjson(@json) x";
        Map<String, Object> result = (Map<String, Object>) provider.invoke("file-1", "sql.hover",
                Map.of("fileId", "file-1", "text", text, "engineState", Map.of(), "cursor", Map.of("line", 1, "column", text.indexOf("openjson") + 3)));
        assertNotNull(result);
        String value = String.valueOf(((List<Map<String, Object>>) result.get("contents")).get(0)
                .get("value"));
        assertTrue(value.startsWith("**openjson** — built-in table function"), value);
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> complete(String textWithCursor, Map<String, Object> engineState)
    {
        int offset = textWithCursor.indexOf('|');
        String text = textWithCursor.substring(0, offset) + textWithCursor.substring(offset + 1);
        Map<String, Object> result = (Map<String, Object>) provider.invoke("file-1", "sql.complete",
                Map.of("fileId", "file-1", "version", 1L, "text", text, "engineState", engineState, "cursor", Map.of("line", 1, "column", offset + 1), "limits", Map.of("maxItems", 200)));
        return ((List<Map<String, Object>>) result.get("items")).stream()
                .filter(i -> !"keyword".equals(i.get("kind")))
                .toList();
    }

    private static List<String> labels(List<Map<String, Object>> items)
    {
        return items.stream()
                .map(i -> String.valueOf(i.get("label")))
                .toList();
    }
}
