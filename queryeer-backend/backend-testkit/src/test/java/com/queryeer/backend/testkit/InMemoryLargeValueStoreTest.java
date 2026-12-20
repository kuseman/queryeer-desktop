package com.queryeer.backend.testkit;

import java.io.IOException;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import com.queryeer.backend.api.LargeValueWriter;
import com.queryeer.backend.contract.query.QueryLargeValueCell;
import com.queryeer.backend.contract.query.QueryLargeValueReadResult;

class InMemoryLargeValueStoreTest
{
    @Test
    void keepsSmallValuesInline()
    {
        InMemoryLargeValueStore store = new InMemoryLargeValueStore(5, 3);

        Assertions.assertEquals("hello", store.storeText("exec-1", "text", null, "hello"));
        Assertions.assertEquals("", store.storeText("exec-1", "text", null, null));
        Assertions.assertEquals(0, store.size());
    }

    @Test
    void storesLargeValuesOfARegisteredExecutionAndReadsThemBack() throws Exception
    {
        InMemoryLargeValueStore store = new InMemoryLargeValueStore(5, 3);
        store.registerExecution("exec-1", "file-1");

        Object cell = store.storeText("exec-1", "json", "application/json", "{\"a\":true}");

        QueryLargeValueCell large = Assertions.assertInstanceOf(QueryLargeValueCell.class, cell);
        Assertions.assertEquals("{\"a", large.preview());
        Assertions.assertEquals(10, large.byteLength());
        Assertions.assertEquals("json", large.logicalType());
        QueryLargeValueReadResult read = store.read(large.ref());
        Assertions.assertEquals("{\"a\":true}", read.content());
        Assertions.assertEquals("application/json", read.contentType());
    }

    @Test
    void countsUtf8BytesAgainstTheInlineLimit()
    {
        InMemoryLargeValueStore store = new InMemoryLargeValueStore(4, 10);
        store.registerExecution("exec-1", "file-1");

        // Three characters, six bytes
        Assertions.assertInstanceOf(QueryLargeValueCell.class, store.storeText("exec-1", null, null, "åäö"));
    }

    @Test
    void writesAsQueryeersWriter() throws Exception
    {
        InMemoryLargeValueStore store = new InMemoryLargeValueStore(100, 10);
        LargeValueWriter writer = store.create("exec-1", null, null);

        writer.writer()
                .write((String) null);
        writer.writer()
                .write("ok");
        Assertions.assertEquals("ok", writer.closeToCell());
        Assertions.assertThrows(IOException.class, () -> writer.writer()
                .write("late"));
    }

    @Test
    void givesOnlyThePreviewWithoutARegisteredExecutionOrAfterCleanup()
    {
        InMemoryLargeValueStore store = new InMemoryLargeValueStore(2, 3);

        Assertions.assertEquals("abc", store.storeText("unregistered", "text", null, "abcdef"));

        store.registerExecution("exec-1", "file-1");
        Assertions.assertInstanceOf(QueryLargeValueCell.class, store.storeText("exec-1", "text", null, "abcdef"));
        Assertions.assertEquals(1, store.size());
        store.cleanupFile("file-1");
        Assertions.assertEquals(0, store.size());
        Assertions.assertEquals("abc", store.storeText("exec-1", "text", null, "abcdef"));
    }
}
