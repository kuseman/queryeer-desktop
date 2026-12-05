package com.queryeer.backend.core.metadata;

import static java.util.Objects.requireNonNull;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Types;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Properties;
import java.util.Queue;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.locks.Lock;
import java.util.concurrent.locks.ReentrantReadWriteLock;
import java.util.function.Consumer;
import java.util.function.Function;

import com.queryeer.backend.api.metadata.MetadataMatch;
import com.queryeer.backend.api.metadata.MetadataNode;
import com.queryeer.backend.api.metadata.MetadataQuery;
import com.queryeer.backend.core.MapperUtils;

import tools.jackson.core.type.TypeReference;

/**
 * One plugin's metadata on disk: one H2 file per connection, {@code <directory>/<sha256(connectionId)>.mv.db}.
 *
 * <p>
 * Concurrency (METADATA_CACHE_SPEC.md, Concurrency):
 * </p>
 * <ul>
 * <li>No H2 call runs on a thread that can be interrupted: every read and write runs on the store's own pool, whose threads are never interrupted; callers only stop waiting. An interrupt during H2's
 * file I/O would close the store.</li>
 * <li>One writer per file: writes and file operations (reset, clear, compact, recovery) run in order on the file's queue.</li>
 * <li>A fair read/write lock per file: a read holds it shared for its whole session, a file operation exclusively.</li>
 * <li>Generations: an operation that invalidates the contents raises the file's generation before it queues; a crawl's result written with an older generation is discarded.</li>
 * <li>Reads never create a file ({@code IFEXISTS=TRUE}); only the writer does.</li>
 * <li>A delete that fails (Windows) renames the file to {@code *.stale}, deleted at the next start.</li>
 * </ul>
 */
final class MetadataStore implements AutoCloseable
{
    static final long MAX_FILE_BYTES = 100L * 1024L * 1024L;
    static final long COMPACT_ABOVE_BYTES = 20L * 1024L * 1024L;
    static final long OPEN_TIMEOUT_MS = 10_000L;
    /** The version of the store's own tables; raise it when they change. */
    static final int STORE_SCHEMA_VERSION = 1;
    private static final String FILE_SUFFIX = ".mv.db";
    /** The SQLState of an open that timed out, so it isn't taken for corruption. */
    private static final String OPEN_TIMEOUT_STATE = "QMOTO";
    private static final String STALE_SUFFIX = ".stale";
    private static final TypeReference<Map<String, Object>> ATTRIBUTES_TYPE = new TypeReference<>()
    {
    };

    /** What a file's {@code meta} table holds: the connection in clear, so a file can be listed without its plugin. */
    record Meta(String connectionId, int formatVersion, String fingerprint, boolean paused)
    {
    }

    /** A stored level: its nodes, to the depth asked for, and its record. */
    record StoredLevel(List<MetadataNode> nodes, LevelRecord level)
    {
    }

    /** What persisting a crawl did: whether it was written at all (an older generation's is discarded) and whether it changed what is stored. */
    record PersistResult(boolean applied, boolean changed, LevelRecord level)
    {
    }

    private final Path directory;
    private final int formatVersion;
    private final Consumer<String> problems;
    private final ExecutorService pool;
    private final ExecutorService opener;
    /** Where a store future's dependent stages run: never the store's own threads, so a caller that waits on the store from one can't deadlock it. */
    private final ExecutorService callbacks;
    private final Map<String, Slot> slots = new ConcurrentHashMap<>();
    private volatile boolean closed;
    private final boolean keepFilesOpen;

    /**
     * @param directory the plugin's folder, created on the first write
     * @param formatVersion the crawler's format version: a file with another one is emptied, keeping its pause
     * @param problems where errors that nothing else reports go (a failed delete), for the log and the panel
     */
    MetadataStore(Path directory, int formatVersion, Consumer<String> problems)
    {
        this(directory, formatVersion, problems, true);
    }

    /**
     * @param keepFilesOpen false for a store that only lists a folder another store may work on later: it never keeps a database open, so closing it shuts nothing down
     */
    MetadataStore(Path directory, int formatVersion, Consumer<String> problems, boolean keepFilesOpen)
    {
        this.keepFilesOpen = keepFilesOpen;
        this.directory = requireNonNull(directory, "directory");
        this.formatVersion = formatVersion;
        this.problems = requireNonNull(problems, "problems");
        this.pool = Executors.newFixedThreadPool(4, daemonThreads("queryeer-metadata-store"));
        // Bounded: an open that hangs holds a thread until it returns
        this.opener = Executors.newFixedThreadPool(2, daemonThreads("queryeer-metadata-open"));
        this.callbacks = Executors.newCachedThreadPool(daemonThreads("queryeer-metadata-callback"));
        deleteStaleFiles(directory, problems);
    }

    /** The connection's file generation: raised by every operation that invalidates its contents. A crawl records it when it starts. */
    long generation(String connectionId)
    {
        return slot(connectionId).generation.get();
    }

    /**
     * Empties every file of another format version, inside its exclusive lock, keeping its pause. Called when the cache is registered, before anything reads it; reads also never return nodes of
     * another format.
     */
    void prepareExisting()
    {
        for (Meta meta : listFiles())
        {
            if (meta.formatVersion() == formatVersion)
            {
                continue;
            }
            Slot slot = slot(meta.connectionId());
            slot.generation.incrementAndGet();
            try
            {
                await(fileOperation(slot, () ->
                {
                    try (Connection connection = open(slot, false, true))
                    {
                        resetFormat(connection);
                    }
                    return null;
                }));
            }
            catch (RuntimeException e)
            {
                problems.accept("Can't reset the metadata cache of " + meta.connectionId() + " to format " + formatVersion + ": " + e.getMessage());
            }
        }
    }

    // Reads: shared lock, never create a file

    Optional<Meta> readMeta(String connectionId)
    {
        return read(connectionId, connection -> readMeta(connection));
    }

    private static Meta readMeta(Connection connection) throws SQLException
    {
        try (PreparedStatement statement = connection.prepareStatement("select connection_id, format_version, fingerprint, paused from meta where id = 1"))
        {
            try (ResultSet resultSet = statement.executeQuery())
            {
                return resultSet.next() ? new Meta(resultSet.getString(1), resultSet.getInt(2), resultSet.getString(3), resultSet.getBoolean(4))
                        : null;
            }
        }
        catch (SQLException e)
        {
            // A file from before its tables exist
            if (isMissingTable(e))
            {
                return null;
            }
            throw e;
        }
    }

    /** The level at {@code path} with its subtree to {@code depth}, when it was ever attempted. */
    Optional<StoredLevel> readLevel(String connectionId, List<String> path, int depth)
    {
        return read(connectionId, connection ->
        {
            Meta meta = readMeta(connection);
            if (meta != null
                    && meta.formatVersion() != formatVersion)
            {
                return null;
            }
            LevelRecord level = readLevelRecord(connection, path);
            if (level == null)
            {
                return null;
            }
            return new StoredLevel(readNodes(connection, MetadataPaths.key(path), Math.max(1, depth)), level);
        });
    }

    Optional<LevelRecord> readLevelRecord(String connectionId, List<String> path)
    {
        return read(connectionId, connection -> readLevelRecord(connection, path));
    }

    private static LevelRecord readLevelRecord(Connection connection, List<String> path) throws SQLException
    {
        try (PreparedStatement statement = connection.prepareStatement("select " + LEVEL_COLUMNS + " from level_state where path_key = ?"))
        {
            statement.setString(1, MetadataPaths.key(path));
            try (ResultSet resultSet = statement.executeQuery())
            {
                return resultSet.next() ? levelRecord(resultSet)
                        : null;
            }
        }
    }

    /**
     * Nodes matching the query, at any depth under its path: shallower first, then by name. Names match case-insensitively; a prefix uses the name index. Children aren't read, so matches have none.
     */
    List<MetadataMatch> find(String connectionId, MetadataQuery query)
    {
        return read(connectionId, connection ->
        {
            Meta meta = readMeta(connection);
            if (meta != null
                    && meta.formatVersion() != formatVersion)
            {
                return List.<MetadataMatch>of();
            }
            StringBuilder sql = new StringBuilder("select path_key, name, kind, attributes_json, crawlable from node where 1 = 1");
            List<Object> parameters = new ArrayList<>();
            if (!query.under()
                    .isEmpty())
            {
                String prefix = MetadataPaths.descendantPrefix(MetadataPaths.key(query.under()));
                sql.append(" and left(path_key, ?) = ?");
                parameters.add(prefix.length());
                parameters.add(prefix);
            }
            if (!query.kinds()
                    .isEmpty())
            {
                sql.append(" and kind = any(?)");
                parameters.add(query.kinds()
                        .toArray(String[]::new));
            }
            if (query.name() != null)
            {
                if (query.namePrefix())
                {
                    sql.append(" and name_lower like ? escape '\\'");
                    parameters.add(likeEscape(lower(query.name())) + "%");
                }
                else
                {
                    sql.append(" and name_lower = ?");
                    parameters.add(lower(query.name()));
                }
            }
            sql.append(" order by depth, name_lower, path_key limit ?");
            parameters.add(query.limit());
            List<MetadataMatch> matches = new ArrayList<>();
            try (PreparedStatement statement = connection.prepareStatement(sql.toString()))
            {
                for (int i = 0; i < parameters.size(); i++)
                {
                    statement.setObject(i + 1, parameters.get(i));
                }
                try (ResultSet resultSet = statement.executeQuery())
                {
                    while (resultSet.next())
                    {
                        String json = resultSet.getString(4);
                        Map<String, Object> attributes = json == null ? Map.of()
                                : MapperUtils.MAPPER.readValue(json, ATTRIBUTES_TYPE);
                        MetadataNode node = new MetadataNode(resultSet.getString(2), resultSet.getString(3), attributes, List.of(), resultSet.getBoolean(5));
                        matches.add(new MetadataMatch(MetadataPaths.path(resultSet.getString(1)), node));
                    }
                }
            }
            return matches;
        }).orElse(List.of());
    }

    /** Every level of the connection that was attempted or used, the root first. */
    List<LevelRecord> readLevels(String connectionId)
    {
        return read(connectionId, connection ->
        {
            List<LevelRecord> levels = new ArrayList<>();
            try (PreparedStatement statement = connection.prepareStatement("select " + LEVEL_COLUMNS + " from level_state order by path_key"))
            {
                try (ResultSet resultSet = statement.executeQuery())
                {
                    while (resultSet.next())
                    {
                        levels.add(levelRecord(resultSet));
                    }
                }
            }
            return levels;
        }).orElse(List.of());
    }

    // Writes: the file's queue

    /**
     * Writes a crawl's result for the level at {@code path}, unless the file's generation moved since the crawl started. Keeps at most {@code maxNodes} nodes, breadth first; a truncated crawl only
     * adds and updates, a complete one replaces the level, removing the subtree of every node that disappeared with the levels below it.
     */
    CompletableFuture<PersistResult> persistCrawl(String connectionId, List<String> path, List<MetadataNode> nodes, long crawlGeneration, String fingerprint, Instant attemptedAt, Instant nextDueAt,
            int maxNodes)
    {
        Slot slot = slot(connectionId);
        return write(slot, connection ->
        {
            if (slot.generation.get() != crawlGeneration)
            {
                return new PersistResult(false, false, null);
            }
            return persist(connection, path, nodes, fingerprint, attemptedAt, nextDueAt, maxNodes);
        }).thenApply(result ->
        {
            afterWrite(connectionId);
            return result;
        });
    }

    /** Records a failed crawl, unless the file's generation moved since it started. The stored nodes stay. */
    CompletableFuture<LevelRecord> recordFailure(String connectionId, List<String> path, String error, long crawlGeneration, Instant attemptedAt, Instant nextDueAt)
    {
        Slot slot = slot(connectionId);
        return write(slot, connection ->
        {
            if (slot.generation.get() != crawlGeneration)
            {
                return null;
            }
            LevelRecord current = levelOrEmpty(connection, path);
            LevelRecord next = new LevelRecord(path, current.usageScore(), current.lastUsedAt(), current.consecutiveFailures() + 1, attemptedAt, current.lastSuccessAt(), attemptedAt, nextDueAt,
                    current.revision(), current.truncated(), error, current.nodeCount());
            writeLevel(connection, next);
            return next;
        });
    }

    /** Adds a use to the level's usage score, creating the level when it is new (so the background crawls it). */
    CompletableFuture<LevelRecord> recordUsage(String connectionId, List<String> path, Instant now)
    {
        return write(slot(connectionId), connection -> addUsage(connection, path, now));
    }

    /**
     * {@link #recordUsage(String, List, Instant)}, unless the cache knows the path isn't a level: a name that isn't one (a typo, a user name) would otherwise become a level that is crawled and fails
     * for days. Null when the use isn't recorded. See {@link #usageCounts(Connection, List)}.
     */
    CompletableFuture<LevelRecord> recordUsageIfListed(String connectionId, List<String> path, Instant now)
    {
        return write(slot(connectionId), connection -> usageCounts(connection, path) ? addUsage(connection, path, now)
                : null);
    }

    /**
     * Whether a use of the level at {@code path} counts: the root always; a stored node when it is crawlable. A path that isn't stored counts unless the level that would list it was crawled in full
     * without it, since a level below an uncrawled one (a table under a database never expanded) or past a truncated crawl can't be known yet. Before the root's first crawl nothing is known, and the
     * root is crawled first, so such a use doesn't count.
     */
    private static boolean usageCounts(Connection connection, List<String> path) throws SQLException
    {
        if (path.isEmpty())
        {
            return true;
        }
        StoredNode node = storedNode(connection, path);
        if (node != null)
        {
            return node.crawlable();
        }
        // The nearest stored ancestor tells which level would list the path
        for (int length = path.size() - 1; length >= 0; length--)
        {
            List<String> ancestor = path.subList(0, length);
            List<String> level;
            if (ancestor.isEmpty())
            {
                level = ancestor;
            }
            else
            {
                StoredNode ancestorNode = storedNode(connection, ancestor);
                if (ancestorNode == null)
                {
                    continue;
                }
                // A crawlable node's children come from its own level, the others' from the level that stores it
                level = ancestorNode.crawlable() ? ancestor
                        : MetadataPaths.path(ancestorNode.levelKey());
            }
            LevelRecord record = readLevelRecord(connection, level);
            boolean crawled = record != null
                    && record.lastSuccessAt() != null;
            if (level.isEmpty()
                    && !crawled)
            {
                return false;
            }
            return !crawled
                    || record.truncated();
        }
        return false;
    }

    private record StoredNode(boolean crawlable, String levelKey)
    {
    }

    private static StoredNode storedNode(Connection connection, List<String> path) throws SQLException
    {
        try (PreparedStatement statement = connection.prepareStatement("select crawlable, level_key from node where path_key = ?"))
        {
            statement.setString(1, MetadataPaths.key(path));
            try (ResultSet resultSet = statement.executeQuery())
            {
                return resultSet.next() ? new StoredNode(resultSet.getBoolean(1), resultSet.getString(2))
                        : null;
            }
        }
    }

    private static LevelRecord addUsage(Connection connection, List<String> path, Instant now) throws SQLException
    {
        LevelRecord current = levelOrEmpty(connection, path);
        LevelRecord next = new LevelRecord(path, MetadataSchedule.addUsage(current.usageScore(), current.lastUsedAt(), now), now, current.consecutiveFailures(), current.lastAttemptAt(),
                current.lastSuccessAt(), current.lastFailureAt(), current.nextDueAt(), current.revision(), current.truncated(), current.lastError(), current.nodeCount());
        writeLevel(connection, next);
        return next;
    }

    /** Sets when the level is crawled next, e.g. for a vault-locked level made due when the vault opens. */
    CompletableFuture<Void> setNextDue(String connectionId, List<String> path, Instant nextDueAt)
    {
        return write(slot(connectionId), connection ->
        {
            LevelRecord current = readLevelRecord(connection, path);
            if (current != null)
            {
                writeLevel(connection, new LevelRecord(path, current.usageScore(), current.lastUsedAt(), current.consecutiveFailures(), current.lastAttemptAt(), current.lastSuccessAt(),
                        current.lastFailureAt(), nextDueAt, current.revision(), current.truncated(), current.lastError(), current.nodeCount()));
            }
            return null;
        });
    }

    CompletableFuture<Void> setPaused(String connectionId, boolean paused)
    {
        return write(slot(connectionId), connection ->
        {
            try (PreparedStatement statement = connection.prepareStatement("update meta set paused = ? where id = 1"))
            {
                statement.setBoolean(1, paused);
                statement.executeUpdate();
            }
            return null;
        });
    }

    /** Empties the connection's file and keeps its pause: a different fingerprint. The next crawl writes the new fingerprint. */
    CompletableFuture<Void> reset(String connectionId)
    {
        Slot slot = slot(connectionId);
        slot.generation.incrementAndGet();
        return fileOperation(slot, () ->
        {
            if (Files.exists(slot.file()))
            {
                try (Connection connection = open(slot, false, true))
                {
                    truncate(connection);
                    try (PreparedStatement statement = connection.prepareStatement("update meta set fingerprint = null where id = 1"))
                    {
                        statement.executeUpdate();
                    }
                }
            }
            return null;
        });
    }

    /** Deletes the connection's file, losing its pause: the panel's Clear, a removed connection, an uninstall. */
    CompletableFuture<Void> clear(String connectionId)
    {
        Slot slot = slot(connectionId);
        slot.generation.incrementAndGet();
        return fileOperation(slot, () ->
        {
            try
            {
                shutdown(slot);
            }
            catch (SQLException e)
            {
                // A corrupt file, or one that doesn't open in time: deleted (or renamed) all the same
            }
            deleteFile(slot.file());
            slot.prepared = false;
            return null;
        });
    }

    /** The size of the connection's file on disk, 0 without one. Read from the file system, so it doesn't open the file. */
    long fileSize(String connectionId)
    {
        requireNonNull(connectionId, "connectionId");
        try
        {
            return Files.size(directory.resolve(sha256(connectionId) + FILE_SUFFIX));
        }
        catch (IOException e)
        {
            return 0;
        }
    }

    /** The connection ids of the plugin's files, from their {@code meta}, e.g. for files of connections the plugin no longer lists. */
    List<Meta> listFiles()
    {
        List<Meta> metas = new ArrayList<>();
        for (Path file : files(directory))
        {
            String name = file.getFileName()
                    .toString();
            String hash = name.substring(0, name.length() - FILE_SUFFIX.length());
            Slot slot = slots.values()
                    .stream()
                    .filter(candidate -> candidate.hash.equals(hash))
                    .findFirst()
                    .orElse(null);
            Optional<Meta> meta = slot != null ? read(slot, MetadataStore::readMeta)
                    : readUnknown(file);
            meta.ifPresent(metas::add);
        }
        return metas;
    }

    /**
     * Finishes the queued writes and closes the files this run opened. The closing runs on the store's threads, queued after each file's writes, so no H2 call runs on the caller's thread, which may
     * be interrupted, and none overlaps a write.
     */
    @Override
    public void close()
    {
        if (closed)
        {
            return;
        }
        List<CompletableFuture<Void>> closing = new ArrayList<>();
        for (Slot slot : slots.values())
        {
            if (slot.opened)
            {
                closing.add(fileOperation(slot, () ->
                {
                    try
                    {
                        shutdown(slot);
                    }
                    catch (SQLException e)
                    {
                        problems.accept("Closing " + slot.file() + " failed: " + e.getMessage());
                    }
                    return null;
                }));
            }
        }
        closed = true;
        try
        {
            CompletableFuture.allOf(closing.toArray(CompletableFuture[]::new))
                    .get(30, TimeUnit.SECONDS);
        }
        catch (InterruptedException e)
        {
            Thread.currentThread()
                    .interrupt();
        }
        catch (ExecutionException | TimeoutException e)
        {
            problems.accept("The metadata store of " + directory + " didn't close its files within 30 seconds: " + e.getMessage());
        }
        pool.shutdown();
        opener.shutdown();
        callbacks.shutdown();
    }

    // Internals

    private static final String LEVEL_COLUMNS = "path_key, usage_score, last_used_at, consecutive_failures, last_attempt_at, last_success_at, last_failure_at, next_due_at, revision, truncated, "
                                                + "last_error, node_count";

    @FunctionalInterface
    private interface SqlWork<T>
    {
        T run(Connection connection) throws Exception;
    }

    @FunctionalInterface
    private interface FileWork<T>
    {
        T run() throws Exception;
    }

    private final class Slot
    {
        final String hash;
        /** Null for a file read only to list it ({@link #readUnknown(Path)}). */
        final String connectionId;
        final ReentrantReadWriteLock lock = new ReentrantReadWriteLock(true);
        final SerialExecutor writer = new SerialExecutor(pool);
        final AtomicLong generation = new AtomicLong();
        /** Whether this run created the tables and checked the meta row. */
        volatile boolean prepared;
        /** Whether this run opened the file, so closing the store shuts it down. */
        volatile boolean opened;
        /** The file's size after it was last compacted: it is compacted again only when it grows half as much again. */
        volatile long compactedAtBytes;

        Slot(String hash, String connectionId)
        {
            this.hash = hash;
            this.connectionId = connectionId;
        }

        /** The file without H2's suffix, as its URL names it. */
        Path base()
        {
            return directory.resolve(hash);
        }

        Path file()
        {
            return directory.resolve(hash + FILE_SUFFIX);
        }
    }

    private Slot slot(String connectionId)
    {
        requireNonNull(connectionId, "connectionId");
        return slots.computeIfAbsent(connectionId, id -> new Slot(sha256(id), id));
    }

    private <T> Optional<T> read(String connectionId, SqlWork<T> work)
    {
        return read(slot(connectionId), work);
    }

    private <T> Optional<T> read(Slot slot, SqlWork<T> work)
    {
        // A closed store reads as empty: e.g. a plugin's deactivate, or a crawler thread that outlived it
        if (closed)
        {
            return Optional.empty();
        }
        CompletableFuture<T> future;
        try
        {
            future = readAsync(slot, work);
        }
        catch (RejectedExecutionException e)
        {
            return Optional.empty();
        }
        return Optional.ofNullable(await(future));
    }

    private <T> CompletableFuture<T> readAsync(Slot slot, SqlWork<T> work)
    {
        return CompletableFuture.supplyAsync(() ->
        {
            Lock shared = slot.lock.readLock();
            shared.lock();
            try
            {
                if (!Files.exists(slot.file()))
                {
                    return null;
                }
                try (Connection connection = open(slot, false, slot.connectionId != null))
                {
                    return work.run(connection);
                }
            }
            catch (RuntimeException e)
            {
                throw e;
            }
            catch (SQLException e)
            {
                // The first write creates the file before its tables: a read in between finds nothing yet
                if (isMissingTable(e))
                {
                    return null;
                }
                throw new MetadataStoreException("Reading the metadata of " + slot.file() + " failed: " + e.getMessage(), e);
            }
            catch (Exception e)
            {
                throw new MetadataStoreException("Reading the metadata of " + slot.file() + " failed: " + e.getMessage(), e);
            }
            finally
            {
                shared.unlock();
            }
        }, pool);
    }

    /** H2's "table not found" (in a database with tables, and in an empty one) and "column not found": tables not created yet, or of an older store schema, rebuilt by the next write. */
    private static boolean isMissingTable(SQLException e)
    {
        return e.getErrorCode() == 42102
                || e.getErrorCode() == 42104
                || e.getErrorCode() == 42122;
    }

    private <T> CompletableFuture<T> write(Slot slot, SqlWork<T> work)
    {
        CompletableFuture<T> future = new CompletableFuture<>();
        if (closed)
        {
            future.completeExceptionally(new IllegalStateException("The metadata store of " + directory + " is closed"));
            return future;
        }
        enqueue(slot, future, () ->
        {
            T result;
            try
            {
                Files.createDirectories(directory);
                if (!Files.exists(slot.file()))
                {
                    // Created again, e.g. after a clear or a delete from outside: its tables too
                    slot.prepared = false;
                }
                try (Connection connection = open(slot, true, true))
                {
                    prepare(slot, connection);
                    connection.setAutoCommit(false);
                    try
                    {
                        result = work.run(connection);
                        connection.commit();
                    }
                    catch (Exception | Error e)
                    {
                        connection.rollback();
                        throw e;
                    }
                }
            }
            catch (Exception e)
            {
                if (isCorruption(e))
                {
                    recover(slot, e);
                }
                throw e;
            }
            // Completed once the connection is closed
            return result;
        });
        return future.thenApplyAsync(Function.identity(), callbacks);
    }

    private <T> CompletableFuture<T> fileOperation(Slot slot, FileWork<T> work)
    {
        CompletableFuture<T> future = new CompletableFuture<>();
        enqueue(slot, future, () ->
        {
            Lock exclusive = slot.lock.writeLock();
            exclusive.lock();
            try
            {
                return work.run();
            }
            finally
            {
                exclusive.unlock();
            }
        });
        return future.thenApplyAsync(Function.identity(), callbacks);
    }

    /** Queues a task on the file's writer; whatever it throws, even an Error, completes the future, and a rejected task (a closed store) fails it. */
    private <T> void enqueue(Slot slot, CompletableFuture<T> future, FileWork<T> task)
    {
        try
        {
            slot.writer.execute(() ->
            {
                try
                {
                    future.complete(task.run());
                }
                catch (Throwable e)
                {
                    future.completeExceptionally(e);
                }
            });
        }
        catch (RejectedExecutionException e)
        {
            future.completeExceptionally(new IllegalStateException("The metadata store of " + directory + " is closed", e));
        }
    }

    /** Waits for a store task; an interrupt stops the waiting, not the task. */
    private static <T> T await(CompletableFuture<T> future)
    {
        try
        {
            return future.get();
        }
        catch (InterruptedException e)
        {
            Thread.currentThread()
                    .interrupt();
            throw new MetadataStoreException("Interrupted while waiting for the metadata store", e);
        }
        catch (ExecutionException e)
        {
            if (e.getCause() instanceof RuntimeException runtime)
            {
                throw runtime;
            }
            throw new MetadataStoreException(e.getCause()
                    .getMessage(), e.getCause());
        }
    }

    /**
     * Opens the file, within {@link #OPEN_TIMEOUT_MS}; a connection that opens late is closed when it arrives. A timeout is reported as such, not as corruption: a slow disk or a virus scan doesn't
     * cost the cache. {@code keepOpen} keeps the database open for 10 s after its last connection, for a file this store works on; a file only listed closes at once.
     */
    private Connection open(Slot slot, boolean create, boolean keepOpenAsked) throws SQLException
    {
        boolean keepOpen = keepOpenAsked
                && keepFilesOpen;
        if (keepOpen)
        {
            slot.opened = true;
        }
        String ifExists = create ? ""
                : ";IFEXISTS=TRUE";
        String closeDelay = keepOpen ? ";DB_CLOSE_DELAY=10"
                : "";
        String url = "jdbc:h2:file:" + slot.base()
                .toAbsolutePath() + ifExists + closeDelay;
        CompletableFuture<Connection> opening = CompletableFuture.supplyAsync(() ->
        {
            try
            {
                return new org.h2.Driver().connect(url, new Properties());
            }
            catch (SQLException e)
            {
                throw new MetadataStoreException(e.getMessage(), e);
            }
        }, opener);
        try
        {
            return opening.get(OPEN_TIMEOUT_MS, TimeUnit.MILLISECONDS);
        }
        catch (TimeoutException e)
        {
            opening.thenAccept(MetadataStore::closeQuietly);
            throw new SQLException("Opening " + slot.file() + " timed out after " + OPEN_TIMEOUT_MS + " ms", OPEN_TIMEOUT_STATE, e);
        }
        catch (ExecutionException e)
        {
            Throwable cause = e.getCause() instanceof MetadataStoreException wrapped
                    && wrapped.getCause() != null ? wrapped.getCause()
                            : e.getCause();
            if (cause instanceof SQLException sql)
            {
                throw sql;
            }
            throw new SQLException("Opening " + slot.file() + " failed: " + cause.getMessage(), cause);
        }
        catch (InterruptedException e)
        {
            // Store threads aren't interrupted; a caller's thread only stops waiting
            Thread.currentThread()
                    .interrupt();
            opening.thenAccept(MetadataStore::closeQuietly);
            throw new SQLException("Interrupted while opening " + slot.file(), e);
        }
    }

    /** Creates the tables and the meta row; empties a file of another format version, keeping its pause. Once per file and run. */
    private void prepare(Slot slot, Connection connection) throws SQLException
    {
        if (slot.prepared)
        {
            return;
        }
        try (Statement statement = connection.createStatement())
        {
            // The tables' own version, apart from the crawler's format: tables of another one are dropped and created again, keeping meta (the pause)
            statement.execute("create table if not exists store_schema(id int primary key, version int not null)");
            int schemaVersion;
            try (ResultSet resultSet = statement.executeQuery("select version from store_schema where id = 1"))
            {
                schemaVersion = resultSet.next() ? resultSet.getInt(1)
                        : 0;
            }
            if (schemaVersion != STORE_SCHEMA_VERSION)
            {
                statement.execute("drop table if exists node");
                statement.execute("drop table if exists level_state");
                statement.execute("drop table if exists crawl_run");
                statement.execute("merge into store_schema(id, version) key(id) values (1, " + STORE_SCHEMA_VERSION + ")");
                // A meta row of an older file: its next crawl stores the fingerprint again
                if (columnExists(connection, "META", "FINGERPRINT"))
                {
                    statement.execute("update meta set fingerprint = null where id = 1");
                }
            }
            statement.execute("""
                    create table if not exists meta(
                      id int primary key,
                      format_version int not null,
                      connection_id varchar not null,
                      fingerprint varchar,
                      paused boolean not null default false)""");
            statement.execute("""
                    create table if not exists node(
                      path_key varchar primary key,
                      parent_key varchar not null,
                      level_key varchar not null,
                      ord int not null,
                      name varchar not null,
                      name_lower varchar not null,
                      depth int not null,
                      kind varchar not null,
                      attributes_json clob,
                      crawlable boolean not null,
                      content_hash varchar not null,
                      last_seen_run bigint not null)""");
            statement.execute("create index if not exists node_parent on node(parent_key, ord)");
            statement.execute("create index if not exists node_level on node(level_key)");
            statement.execute("create index if not exists node_name on node(name_lower)");
            statement.execute("""
                    create table if not exists level_state(
                      path_key varchar primary key,
                      usage_score double not null,
                      last_used_at timestamp with time zone,
                      consecutive_failures int not null,
                      last_attempt_at timestamp with time zone,
                      last_success_at timestamp with time zone,
                      last_failure_at timestamp with time zone,
                      next_due_at timestamp with time zone,
                      revision bigint not null,
                      truncated boolean not null,
                      last_error varchar,
                      node_count int not null)""");
            statement.execute("""
                    create table if not exists crawl_run(
                      run_id bigint primary key,
                      path_key varchar not null,
                      finished_at timestamp with time zone not null,
                      node_count int not null)""");
        }
        Meta meta = readMeta(connection);
        if (meta == null)
        {
            try (PreparedStatement statement = connection.prepareStatement("insert into meta(id, format_version, connection_id, fingerprint, paused) values (1, ?, ?, null, false)"))
            {
                statement.setInt(1, formatVersion);
                statement.setString(2, slot.connectionId);
                statement.executeUpdate();
            }
        }
        else if (meta.formatVersion() != formatVersion)
        {
            resetFormat(connection);
        }
        slot.prepared = true;
    }

    private static boolean columnExists(Connection connection, String table, String column) throws SQLException
    {
        try (PreparedStatement statement = connection.prepareStatement("select count(*) from information_schema.columns where table_schema = 'PUBLIC' and table_name = ? and column_name = ?"))
        {
            statement.setString(1, table);
            statement.setString(2, column);
            try (ResultSet resultSet = statement.executeQuery())
            {
                resultSet.next();
                return resultSet.getInt(1) > 0;
            }
        }
    }

    /** Empties the file for this store's format version, keeping its pause. */
    private void resetFormat(Connection connection) throws SQLException
    {
        truncate(connection);
        try (PreparedStatement statement = connection.prepareStatement("update meta set format_version = ?, fingerprint = null where id = 1"))
        {
            statement.setInt(1, formatVersion);
            statement.executeUpdate();
        }
    }

    private PersistResult persist(Connection connection, List<String> path, List<MetadataNode> nodes, String fingerprint, Instant attemptedAt, Instant nextDueAt, int maxNodes) throws SQLException
    {
        String levelKey = MetadataPaths.key(path);
        long runId = nextRunId(connection);

        // Breadth first, so a truncated crawl keeps the upper levels
        List<Row> rows = new ArrayList<>();
        Queue<Pending> queue = new ArrayDeque<>();
        int ord = 0;
        for (MetadataNode node : nodes)
        {
            queue.add(new Pending(path, levelKey, node, ord++));
        }
        boolean truncated = false;
        Set<String> seen = new HashSet<>();
        while (!queue.isEmpty())
        {
            Pending pending = queue.poll();
            if (rows.size() >= maxNodes)
            {
                truncated = true;
                break;
            }
            List<String> nodePath = MetadataPaths.child(pending.parentPath(), pending.node()
                    .name());
            String nodeKey = MetadataPaths.key(nodePath);
            // Names are unique among siblings: a second one with the same name is left out, with its children
            if (!seen.add(nodeKey))
            {
                continue;
            }
            rows.add(new Row(nodeKey, pending.parentKey(), pending.ord(), nodePath.size(), pending.node()));
            int childOrd = 0;
            // A crawlable node's children come from its own crawl
            if (!pending.node()
                    .crawlable())
            {
                for (MetadataNode child : pending.node()
                        .children())
                {
                    queue.add(new Pending(nodePath, nodeKey, child, childOrd++));
                }
            }
        }

        Map<String, String> before = new HashMap<>();
        try (PreparedStatement statement = connection.prepareStatement("select path_key, content_hash from node where level_key = ?"))
        {
            statement.setString(1, levelKey);
            try (ResultSet resultSet = statement.executeQuery())
            {
                while (resultSet.next())
                {
                    before.put(resultSet.getString(1), resultSet.getString(2));
                }
            }
        }

        boolean changed = false;
        try (PreparedStatement merge = connection.prepareStatement("""
                merge into node(path_key, parent_key, level_key, ord, name, name_lower, depth, kind, attributes_json, crawlable, content_hash, last_seen_run)
                key(path_key) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"""))
        {
            for (Row row : rows)
            {
                String attributes = MapperUtils.MAPPER.writeValueAsString(row.node()
                        .attributes());
                MetadataNode node = row.node();
                String hash = sha256(String.join("\u0000", row.parentKey(), String.valueOf(row.ord()), node.kind(), attributes, String.valueOf(node.crawlable())));
                if (!hash.equals(before.get(row.key())))
                {
                    changed = true;
                }
                merge.setString(1, row.key());
                merge.setString(2, row.parentKey());
                merge.setString(3, levelKey);
                merge.setInt(4, row.ord());
                merge.setString(5, node.name());
                merge.setString(6, lower(node.name()));
                merge.setInt(7, row.depth());
                merge.setString(8, node.kind());
                merge.setString(9, attributes);
                merge.setBoolean(10, node.crawlable());
                merge.setString(11, hash);
                merge.setLong(12, runId);
                merge.addBatch();
            }
            merge.executeBatch();
        }

        if (!truncated)
        {
            List<String> gone = new ArrayList<>();
            try (PreparedStatement statement = connection.prepareStatement("select path_key from node where level_key = ? and last_seen_run <> ?"))
            {
                statement.setString(1, levelKey);
                statement.setLong(2, runId);
                try (ResultSet resultSet = statement.executeQuery())
                {
                    while (resultSet.next())
                    {
                        gone.add(resultSet.getString(1));
                    }
                }
            }
            for (String key : gone)
            {
                removeSubtree(connection, key);
            }
            changed |= !gone.isEmpty();
        }

        int nodeCount = countLevelNodes(connection, levelKey);
        LevelRecord current = levelOrEmpty(connection, path);
        LevelRecord next = new LevelRecord(path, current.usageScore(), current.lastUsedAt(), 0, attemptedAt, attemptedAt, null, nextDueAt, current.revision() + (changed ? 1
                : 0), truncated, null, nodeCount);
        writeLevel(connection, next);

        if (fingerprint != null)
        {
            try (PreparedStatement statement = connection.prepareStatement("update meta set fingerprint = ? where id = 1"))
            {
                statement.setString(1, fingerprint);
                statement.executeUpdate();
            }
        }
        try (PreparedStatement statement = connection.prepareStatement("insert into crawl_run(run_id, path_key, finished_at, node_count) values (?, ?, ?, ?)"))
        {
            statement.setLong(1, runId);
            statement.setString(2, levelKey);
            statement.setObject(3, attemptedAt.atOffset(ZoneOffset.UTC));
            statement.setInt(4, rows.size());
            statement.executeUpdate();
        }
        // Only the latest runs are kept
        try (PreparedStatement statement = connection.prepareStatement("delete from crawl_run where run_id < ?"))
        {
            statement.setLong(1, runId - 1000);
            statement.executeUpdate();
        }
        return new PersistResult(true, changed, next);
    }

    private record Pending(List<String> parentPath, String parentKey, MetadataNode node, int ord)
    {
    }

    private record Row(String key, String parentKey, int ord, int depth, MetadataNode node)
    {
    }

    /** Removes a node that disappeared: it, everything below it, and the levels at and below it. */
    private static void removeSubtree(Connection connection, String key) throws SQLException
    {
        String prefix = MetadataPaths.descendantPrefix(key);
        try (PreparedStatement statement = connection.prepareStatement("delete from node where path_key = ? or left(path_key, ?) = ?"))
        {
            statement.setString(1, key);
            statement.setInt(2, prefix.length());
            statement.setString(3, prefix);
            statement.executeUpdate();
        }
        try (PreparedStatement statement = connection.prepareStatement("delete from level_state where path_key = ? or left(path_key, ?) = ?"))
        {
            statement.setString(1, key);
            statement.setInt(2, prefix.length());
            statement.setString(3, prefix);
            statement.executeUpdate();
        }
    }

    private static long nextRunId(Connection connection) throws SQLException
    {
        try (Statement statement = connection.createStatement(); ResultSet resultSet = statement.executeQuery("select coalesce(max(run_id), 0) + 1 from crawl_run"))
        {
            resultSet.next();
            return resultSet.getLong(1);
        }
    }

    private static int countLevelNodes(Connection connection, String levelKey) throws SQLException
    {
        try (PreparedStatement statement = connection.prepareStatement("select count(*) from node where level_key = ?"))
        {
            statement.setString(1, levelKey);
            try (ResultSet resultSet = statement.executeQuery())
            {
                resultSet.next();
                return resultSet.getInt(1);
            }
        }
    }

    /** The nodes under {@code parentKey}, in crawl order, with their children to {@code depth}. */
    private static List<MetadataNode> readNodes(Connection connection, String parentKey, int depth) throws SQLException
    {
        // One query per depth: the keys of a depth are the parents of the next
        Map<String, List<NodeRow>> childrenByParent = new LinkedHashMap<>();
        List<String> parents = List.of(parentKey);
        for (int level = 0; level < depth
                && !parents.isEmpty(); level++)
        {
            List<String> next = new ArrayList<>();
            try (PreparedStatement statement = connection
                    .prepareStatement("select path_key, parent_key, name, kind, attributes_json, crawlable from node where parent_key = any(?) order by parent_key, ord"))
            {
                statement.setObject(1, parents.toArray(String[]::new));
                try (ResultSet resultSet = statement.executeQuery())
                {
                    while (resultSet.next())
                    {
                        NodeRow row = new NodeRow(resultSet.getString(1), resultSet.getString(3), resultSet.getString(4), resultSet.getString(5), resultSet.getBoolean(6));
                        childrenByParent.computeIfAbsent(resultSet.getString(2), _ -> new ArrayList<>())
                                .add(row);
                        next.add(row.key());
                    }
                }
            }
            parents = next;
        }
        return build(childrenByParent, parentKey);
    }

    private record NodeRow(String key, String name, String kind, String attributesJson, boolean crawlable)
    {
    }

    private static List<MetadataNode> build(Map<String, List<NodeRow>> childrenByParent, String parentKey)
    {
        List<MetadataNode> nodes = new ArrayList<>();
        for (NodeRow row : childrenByParent.getOrDefault(parentKey, List.of()))
        {
            Map<String, Object> attributes = row.attributesJson() == null ? Map.of()
                    : MapperUtils.MAPPER.readValue(row.attributesJson(), ATTRIBUTES_TYPE);
            nodes.add(new MetadataNode(row.name(), row.kind(), attributes, build(childrenByParent, row.key()), row.crawlable()));
        }
        return nodes;
    }

    private static String lower(String name)
    {
        return name.toLowerCase(Locale.ROOT);
    }

    /** Escapes LIKE's wildcards and its escape character, the backslash. */
    private static String likeEscape(String value)
    {
        return value.replace("\\", "\\\\")
                .replace("%", "\\%")
                .replace("_", "\\_");
    }

    private static LevelRecord levelOrEmpty(Connection connection, List<String> path) throws SQLException
    {
        LevelRecord level = readLevelRecord(connection, path);
        return level != null ? level
                : LevelRecord.empty(path);
    }

    private static LevelRecord levelRecord(ResultSet resultSet) throws SQLException
    {
        return new LevelRecord(MetadataPaths.path(resultSet.getString(1)), resultSet.getDouble(2), instant(resultSet, 3), resultSet.getInt(4), instant(resultSet, 5), instant(resultSet, 6),
                instant(resultSet, 7), instant(resultSet, 8), resultSet.getLong(9), resultSet.getBoolean(10), resultSet.getString(11), resultSet.getInt(12));
    }

    private static void writeLevel(Connection connection, LevelRecord level) throws SQLException
    {
        try (PreparedStatement statement = connection.prepareStatement("merge into level_state(" + LEVEL_COLUMNS + ") key(path_key) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"))
        {
            statement.setString(1, MetadataPaths.key(level.path()));
            statement.setDouble(2, level.usageScore());
            setInstant(statement, 3, level.lastUsedAt());
            statement.setInt(4, level.consecutiveFailures());
            setInstant(statement, 5, level.lastAttemptAt());
            setInstant(statement, 6, level.lastSuccessAt());
            setInstant(statement, 7, level.lastFailureAt());
            setInstant(statement, 8, level.nextDueAt());
            statement.setLong(9, level.revision());
            statement.setBoolean(10, level.truncated());
            statement.setString(11, level.lastError());
            statement.setInt(12, level.nodeCount());
            statement.executeUpdate();
        }
    }

    private static Instant instant(ResultSet resultSet, int column) throws SQLException
    {
        OffsetDateTime value = resultSet.getObject(column, OffsetDateTime.class);
        return value == null ? null
                : value.toInstant();
    }

    private static void setInstant(PreparedStatement statement, int index, Instant value) throws SQLException
    {
        if (value == null)
        {
            statement.setNull(index, Types.TIMESTAMP_WITH_TIMEZONE);
        }
        else
        {
            // H2 keeps microseconds: stored truncated, a value reads back as it was written
            statement.setObject(index, value.truncatedTo(ChronoUnit.MICROS)
                    .atOffset(ZoneOffset.UTC));
        }
    }

    private static void truncate(Connection connection) throws SQLException
    {
        try (Statement statement = connection.createStatement())
        {
            statement.execute("delete from node");
            statement.execute("delete from level_state");
            statement.execute("delete from crawl_run");
        }
    }

    /** After a write: a file over 100 MB is deleted (crawled again from scratch), one over 20 MB compacted. */
    private void afterWrite(String connectionId)
    {
        Slot slot = slot(connectionId);
        long size = size(slot.file());
        if (size > MAX_FILE_BYTES)
        {
            problems.accept("The metadata cache of " + connectionId + " grew over " + (MAX_FILE_BYTES / (1024 * 1024)) + " MB and was deleted; it is crawled again");
            clear(connectionId);
        }
        else if (size > COMPACT_ABOVE_BYTES
                && size > slot.compactedAtBytes + slot.compactedAtBytes / 2)
        {
            fileOperation(slot, () ->
            {
                if (Files.exists(slot.file()))
                {
                    try (Connection connection = open(slot, false, true); Statement statement = connection.createStatement())
                    {
                        statement.execute("SHUTDOWN COMPACT");
                    }
                    slot.prepared = false;
                    slot.compactedAtBytes = size(slot.file());
                }
                return null;
            });
        }
    }

    /** A corrupt file is deleted, and crawled again; its pause is lost. */
    private void recover(Slot slot, Exception cause)
    {
        slot.generation.incrementAndGet();
        problems.accept("The metadata cache file " + slot.file() + " was corrupt and is deleted: " + cause.getMessage());
        Lock exclusive = slot.lock.writeLock();
        exclusive.lock();
        try
        {
            try
            {
                shutdown(slot);
            }
            catch (SQLException e)
            {
                // A corrupt file may not open to be shut down
            }
            deleteFile(slot.file());
            slot.prepared = false;
        }
        finally
        {
            exclusive.unlock();
        }
    }

    /** Closes the database of a file, if it is open, so it can be deleted or compacted. */
    private void shutdown(Slot slot) throws SQLException
    {
        if (!Files.exists(slot.file()))
        {
            return;
        }
        try (Connection connection = open(slot, false, false); Statement statement = connection.createStatement())
        {
            statement.execute("SHUTDOWN");
        }
        slot.prepared = false;
        slot.opened = false;
    }

    private void deleteFile(Path file)
    {
        try
        {
            Files.deleteIfExists(file);
        }
        catch (Exception e)
        {
            // Windows: an open file can't be deleted, but can often be renamed, for deleting at the next start
            try
            {
                Files.move(file, file.resolveSibling(file.getFileName() + STALE_SUFFIX), StandardCopyOption.REPLACE_EXISTING);
            }
            catch (Exception renameFailure)
            {
                problems.accept("Can't delete " + file + ": " + e.getMessage());
            }
        }
        try
        {
            Files.deleteIfExists(traceFile(file));
        }
        catch (Exception e)
        {
            // Only H2's log
        }
    }

    private static Path traceFile(Path file)
    {
        String name = file.getFileName()
                .toString();
        return file.resolveSibling(name.substring(0, name.length() - FILE_SUFFIX.length()) + ".trace.db");
    }

    private static void deleteStaleFiles(Path directory, Consumer<String> problems)
    {
        if (!Files.isDirectory(directory))
        {
            return;
        }
        try (DirectoryStream<Path> stale = Files.newDirectoryStream(directory, "*" + STALE_SUFFIX))
        {
            for (Path file : stale)
            {
                try
                {
                    Files.deleteIfExists(file);
                }
                catch (Exception e)
                {
                    problems.accept("Can't delete " + file + ": " + e.getMessage());
                }
            }
        }
        catch (Exception e)
        {
            problems.accept("Can't list " + directory + ": " + e.getMessage());
        }
    }

    private static List<Path> files(Path directory)
    {
        List<Path> files = new ArrayList<>();
        if (!Files.isDirectory(directory))
        {
            return files;
        }
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(directory, "*" + FILE_SUFFIX))
        {
            stream.forEach(files::add);
        }
        catch (Exception e)
        {
            // Listed as none
        }
        return files;
    }

    /** The meta of a file no slot has yet, opened read-only on the pool. */
    private Optional<Meta> readUnknown(Path file)
    {
        String name = file.getFileName()
                .toString();
        Slot slot = new Slot(name.substring(0, name.length() - FILE_SUFFIX.length()), null);
        try
        {
            return read(slot, MetadataStore::readMeta);
        }
        catch (RuntimeException e)
        {
            return Optional.empty();
        }
    }

    private static long size(Path file)
    {
        try
        {
            return Files.exists(file) ? Files.size(file)
                    : 0L;
        }
        catch (Exception e)
        {
            return 0L;
        }
    }

    static boolean isCorruption(Throwable error)
    {
        for (Throwable cause = error; cause != null; cause = cause.getCause())
        {
            if (cause instanceof SQLException sql
                    && ("90030".equals(sql.getSQLState())
                            || sql.getErrorCode() == 90030
                            || sql.getErrorCode() == 90028))
            {
                return true;
            }
            if (cause instanceof SQLException sql
                    && OPEN_TIMEOUT_STATE.equals(sql.getSQLState()))
            {
                return false;
            }
            String message = cause.getMessage();
            // MVStore's ERROR_FILE_CORRUPT (6) arrives as a general error (50000): "File corrupted in chunk ... [2.3.232/6]"
            if (message != null
                    && (message.contains("File corrupted")
                            || message.contains("[90030-")
                            || message.contains("[90028-")
                            || message.matches("(?s).*\\[[0-9.]+/6\\].*")))
            {
                return true;
            }
            if (cause instanceof java.io.EOFException)
            {
                return true;
            }
        }
        return false;
    }

    static String sha256(String value)
    {
        try
        {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256")
                            .digest(value.getBytes(StandardCharsets.UTF_8)));
        }
        catch (NoSuchAlgorithmException e)
        {
            throw new IllegalStateException(e);
        }
    }

    private static void closeQuietly(Connection connection)
    {
        try
        {
            if (connection != null)
            {
                connection.close();
            }
        }
        catch (SQLException e)
        {
            // Closing a late connection only frees the file
        }
    }

    static ThreadFactory daemonThreads(String name)
    {
        AtomicInteger count = new AtomicInteger();
        return runnable ->
        {
            Thread thread = new Thread(runnable, name + "-" + count.incrementAndGet());
            thread.setDaemon(true);
            return thread;
        };
    }

    /** A store failure a caller sees. */
    static final class MetadataStoreException extends RuntimeException
    {
        MetadataStoreException(String message, Throwable cause)
        {
            super(message, cause);
        }
    }
}
