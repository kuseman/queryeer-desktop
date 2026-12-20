package com.queryeer.backend.testkit;

import static java.util.Objects.requireNonNull;

import java.io.IOException;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import com.queryeer.backend.api.LargeValueStore;
import com.queryeer.backend.api.LargeValueWriter;
import com.queryeer.backend.contract.query.QueryLargeValueCell;
import com.queryeer.backend.contract.query.QueryLargeValueReadResult;

/**
 * A {@link LargeValueStore} that keeps values in memory and gives the cells Queryeer's store gives: a value of at most {@code inlineMaxBytes} UTF-8 bytes is inline text; a larger one is a
 * {@link QueryLargeValueCell} with the first {@code previewMaxChars} characters, its byte length and a ref that {@link #read(String)} resolves, or only the preview when its execution isn't registered
 * with a file (or that file was cleaned up). For tests of how a query engine writes large values; small limits make a short value large. Since 0.28.
 */
public final class InMemoryLargeValueStore implements LargeValueStore
{
    /** Queryeer's default inline limit, in UTF-8 bytes. */
    public static final int DEFAULT_INLINE_MAX_BYTES = 16 * 1024;
    /** Queryeer's default preview length, in characters. */
    public static final int DEFAULT_PREVIEW_MAX_CHARS = 16 * 1024;

    private final int inlineMaxBytes;
    private final int previewMaxChars;
    private final Map<String, Entry> entriesByRef = new ConcurrentHashMap<>();
    private final Map<String, String> fileByExecutionId = new ConcurrentHashMap<>();
    private final Set<String> closedExecutionIds = ConcurrentHashMap.newKeySet();

    /** A store with Queryeer's default limits. */
    public InMemoryLargeValueStore()
    {
        this(DEFAULT_INLINE_MAX_BYTES, DEFAULT_PREVIEW_MAX_CHARS);
    }

    /** A store with the given limits; as in Queryeer, the inline limit is at least 1 and the preview at least 0. */
    public InMemoryLargeValueStore(int inlineMaxBytes, int previewMaxChars)
    {
        this.inlineMaxBytes = Math.max(1, inlineMaxBytes);
        this.previewMaxChars = Math.max(0, previewMaxChars);
    }

    @Override
    public LargeValueWriter create(String queryExecutionId, String logicalType, String contentType)
    {
        return new MemoryWriter(requireNonNull(queryExecutionId, "queryExecutionId"), logicalType == null
                || logicalType.isBlank() ? "text"
                        : logicalType,
                contentType);
    }

    @Override
    public QueryLargeValueReadResult read(String ref)
    {
        Entry entry = entriesByRef.get(ref);
        if (entry == null)
        {
            return null;
        }
        return new QueryLargeValueReadResult(ref, entry.logicalType(), entry.byteLength(), entry.content(), entry.contentType());
    }

    @Override
    public void registerExecution(String queryExecutionId, String fileId)
    {
        if (queryExecutionId != null
                && fileId != null)
        {
            closedExecutionIds.remove(queryExecutionId);
            fileByExecutionId.put(queryExecutionId, fileId);
        }
    }

    @Override
    public void cleanupFile(String fileId)
    {
        if (fileId == null)
        {
            return;
        }
        fileByExecutionId.entrySet()
                .removeIf(entry ->
                {
                    if (fileId.equals(entry.getValue()))
                    {
                        closedExecutionIds.add(entry.getKey());
                        return true;
                    }
                    return false;
                });
        entriesByRef.values()
                .removeIf(entry -> fileId.equals(entry.fileId()));
    }

    /** The number of values held, for asserting that cleanup released them. */
    public int size()
    {
        return entriesByRef.size();
    }

    /** Writes as Queryeer's writer does: null and empty writes are ignored, a write after close or abort fails. */
    private final class MemoryWriter extends Writer implements LargeValueWriter
    {
        private final String queryExecutionId;
        private final String logicalType;
        private final String contentType;
        private final StringBuilder content = new StringBuilder();
        private boolean closed;
        private Object cell;

        MemoryWriter(String queryExecutionId, String logicalType, String contentType)
        {
            this.queryExecutionId = queryExecutionId;
            this.logicalType = logicalType;
            this.contentType = contentType;
        }

        @Override
        public Writer writer()
        {
            return this;
        }

        @Override
        public void write(char[] cbuf, int off, int len) throws IOException
        {
            if (cbuf == null)
            {
                return;
            }
            ensureOpen();
            content.append(cbuf, off, len);
        }

        @Override
        public void write(String str, int off, int len) throws IOException
        {
            if (str == null
                    || len <= 0)
            {
                return;
            }
            ensureOpen();
            content.append(str, off, off + len);
        }

        @Override
        public void write(String str) throws IOException
        {
            if (str == null
                    || str.isEmpty())
            {
                return;
            }
            write(str, 0, str.length());
        }

        @Override
        public void flush()
        {
        }

        @Override
        public void close() throws IOException
        {
            closeToCell();
        }

        @Override
        public Object closeToCell() throws IOException
        {
            if (closed)
            {
                return cell;
            }
            closed = true;
            String raw = content.toString();
            // As Queryeer stores it: UTF-8, with malformed characters replaced
            byte[] bytes = raw.getBytes(StandardCharsets.UTF_8);
            String text = new String(bytes, StandardCharsets.UTF_8);
            long byteLength = bytes.length;
            if (byteLength <= inlineMaxBytes)
            {
                cell = text;
                return cell;
            }
            String preview = raw.substring(0, Math.min(previewMaxChars, raw.length()));
            String fileId = fileByExecutionId.get(queryExecutionId);
            if (fileId == null
                    || closedExecutionIds.contains(queryExecutionId))
            {
                closedExecutionIds.remove(queryExecutionId);
                cell = preview;
                return cell;
            }
            String ref = UUID.randomUUID()
                    .toString();
            entriesByRef.put(ref, new Entry(fileId, text, logicalType, contentType, byteLength));
            cell = new QueryLargeValueCell(logicalType, byteLength, preview, ref, contentType);
            return cell;
        }

        @Override
        public void abort()
        {
            closed = true;
        }

        private void ensureOpen() throws IOException
        {
            if (closed)
            {
                throw new IOException("large value writer is closed");
            }
        }
    }

    private record Entry(String fileId, String content, String logicalType, String contentType, long byteLength)
    {
    }
}
