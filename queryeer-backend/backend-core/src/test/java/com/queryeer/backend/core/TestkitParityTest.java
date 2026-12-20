package com.queryeer.backend.core;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.queryeer.backend.api.LargeValueStore;
import com.queryeer.backend.api.LargeValueWriter;
import com.queryeer.backend.api.PayloadMapper;
import com.queryeer.backend.contract.query.QueryLargeValueCell;
import com.queryeer.backend.contract.query.QueryLargeValueReadResult;
import com.queryeer.backend.testkit.InMemoryLargeValueStore;
import com.queryeer.backend.testkit.TestPayloadMapper;

import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.SerializationFeature;

/** The test kit's stand-ins behave as Queryeer's own, which plugins' tests rely on. */
class TestkitParityTest
{
    @TempDir
    Path tempDir;

    record Settings(String name, int port, List<String> tags)
    {
    }

    @Test
    void payloadMapperMapsAsQueryeers()
    {
        PayloadMapper host = new JacksonPayloadMapper();
        PayloadMapper testkit = new TestPayloadMapper();
        Map<String, Object> value = new HashMap<>();
        value.put("name", "db");
        value.put("port", null);
        value.put("tags", List.of("t"));
        value.put("unknown", 1);
        Map<String, Object> wrongType = Map.of("tags", "not a list");

        Assertions.assertEquals(host.convert(value, Settings.class), testkit.convert(value, Settings.class));
        Assertions.assertEquals(host.convertToList(value, Settings.class), testkit.convertToList(value, Settings.class));
        Assertions.assertEquals(host.convertToList(null, Settings.class), testkit.convertToList(null, Settings.class));
        Assertions.assertThrows(IllegalArgumentException.class, () -> host.convert(wrongType, Settings.class));
        Assertions.assertThrows(IllegalArgumentException.class, () -> testkit.convert(wrongType, Settings.class));
        Assertions.assertEquals(host.parseJson("{\"name\":\"x\",\"extra\":[]}", Settings.class), testkit.parseJson("{\"name\":\"x\",\"extra\":[]}", Settings.class));
        Assertions.assertEquals(host.parseJson("  ", Settings.class), testkit.parseJson("  ", Settings.class));
        Assertions.assertEquals(host.writeJson(new Settings("a", 1, List.of("t"))), testkit.writeJson(new Settings("a", 1, List.of("t"))));
        for (DeserializationFeature feature : DeserializationFeature.values())
        {
            Assertions.assertEquals(MapperUtils.MAPPER.isEnabled(feature), TestPayloadMapper.JSON_MAPPER.isEnabled(feature), feature.name());
        }
        for (SerializationFeature feature : SerializationFeature.values())
        {
            Assertions.assertEquals(MapperUtils.MAPPER.isEnabled(feature), TestPayloadMapper.JSON_MAPPER.isEnabled(feature), feature.name());
        }
    }

    @Test
    void largeValueStoreGivesTheCellsQueryeersGives() throws Exception
    {
        for (int[] limits : new int[][] { { 5, 3 }, { 1, 0 }, { 0, -1 }, { 6, 10 } })
        {
            LargeValueStore host = new DefaultLargeValueStore(tempDir.resolve("store-" + limits[0] + "-" + limits[1]), limits[0], limits[1]);
            LargeValueStore testkit = new InMemoryLargeValueStore(limits[0], limits[1]);
            Assertions.assertEquals(run(host), run(testkit), "limits " + limits[0] + ", " + limits[1]);
        }
    }

    @Test
    void largeValueWriterWritesAsQueryeers() throws Exception
    {
        for (int[] limits : new int[][] { { 5, 3 }, { 8, 20 } })
        {
            LargeValueStore host = new DefaultLargeValueStore(tempDir.resolve("writer-" + limits[0]), limits[0], limits[1]);
            LargeValueStore testkit = new InMemoryLargeValueStore(limits[0], limits[1]);
            Assertions.assertEquals(write(host), write(testkit), "limits " + limits[0] + ", " + limits[1]);
        }
    }

    /** Chunked, char[], null and malformed writes, and writes after close and abort. */
    private static List<Object> write(LargeValueStore store) throws Exception
    {
        List<Object> results = new ArrayList<>();
        store.registerExecution("exec-1", "file-1");

        LargeValueWriter chunked = store.create("exec-1", "text", null);
        chunked.writer()
                .write("abc");
        chunked.writer()
                .write("defgh".toCharArray(), 1, 3);
        chunked.writer()
                .write((String) null);
        chunked.writer()
                .write((char[]) null, 0, 0);
        chunked.writer()
                .write("", 0, 0);
        chunked.writer()
                .write("ijklmnop", 2, 4);
        results.add(describe(store, chunked.closeToCell()));
        results.add(describe(store, chunked.closeToCell()));
        results.add(failsAfterClose(chunked));

        LargeValueWriter close = store.create("exec-1", "text", null);
        close.writer()
                .write("xy");
        close.close();
        results.add(failsAfterClose(close));

        LargeValueWriter aborted = store.create("exec-1", "text", null);
        aborted.writer()
                .write("abcdefghij");
        aborted.abort();
        results.add(failsAfterClose(aborted));
        results.add(describe(store, aborted.closeToCell()));

        // A lone surrogate, inline and spilled
        results.add(describe(store, store.storeText("exec-1", "text", null, "a\ud800b")));
        results.add(describe(store, store.storeText("exec-1", "text", null, "abcdefgh\ud800ijklmnop")));
        return results;
    }

    private static boolean failsAfterClose(LargeValueWriter writer)
    {
        try
        {
            writer.writer()
                    .write("more");
            return false;
        }
        catch (java.io.IOException e)
        {
            return true;
        }
    }

    /** The cells and read results for a series of writes, with refs left out. */
    private static List<Object> run(LargeValueStore store) throws Exception
    {
        List<Object> results = new ArrayList<>();
        List<String> texts = List.of("", "hello", "abcde", "abcdef", "åäö", "{\"a\":true}", "x".repeat(100));
        for (String text : texts)
        {
            results.add(describe(store, store.storeText("unregistered", "text", null, text)));
        }
        store.registerExecution("exec-1", "file-1");
        for (String text : texts)
        {
            results.add(describe(store, store.storeText("exec-1", " ", "application/json", text)));
            results.add(describe(store, store.storeText("exec-1", null, null, text)));
        }
        store.cleanupFile("file-1");
        for (String text : texts)
        {
            results.add(describe(store, store.storeText("exec-1", "text", null, text)));
        }
        store.registerExecution("exec-1", "file-2");
        results.add(describe(store, store.storeText("exec-1", "text", null, "registered again")));
        return results;
    }

    private static Object describe(LargeValueStore store, Object cell) throws Exception
    {
        if (cell instanceof QueryLargeValueCell large)
        {
            QueryLargeValueReadResult read = store.read(large.ref());
            return List.of(large.kind(), large.logicalType(), large.byteLength(), large.preview(), String.valueOf(large.contentType()), read.logicalType(), read.byteLength(), read.content(),
                    String.valueOf(read.contentType()));
        }
        return cell;
    }
}
