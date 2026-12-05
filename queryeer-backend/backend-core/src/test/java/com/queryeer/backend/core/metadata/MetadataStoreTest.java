package com.queryeer.backend.core.metadata;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.queryeer.backend.api.metadata.MetadataNode;
import com.queryeer.backend.core.metadata.MetadataStore.StoredLevel;

class MetadataStoreTest
{
    private static final Instant T0 = Instant.parse("2026-12-01T10:00:00Z");
    private static final Instant LATER = T0.plusSeconds(120);

    @TempDir
    Path directory;

    private final List<String> problems = new CopyOnWriteArrayList<>();
    private MetadataStore store;

    @BeforeEach
    void open()
    {
        store = new MetadataStore(directory, 1, problems::add);
    }

    @AfterEach
    void close()
    {
        store.close();
    }

    private static MetadataNode collection(String name, boolean crawlable)
    {
        return new MetadataNode(name, "collection", Map.of("documents", 10), List.of(), crawlable);
    }

    private static MetadataNode database(String name, MetadataNode... children)
    {
        return new MetadataNode(name, "database", Map.of(), List.of(children), false);
    }

    private static MetadataNode field(String name, String type)
    {
        return MetadataNode.leaf(name, "field", Map.of("types", List.of(type)));
    }

    private MetadataStore.PersistResult persist(String connection, List<String> path, List<MetadataNode> nodes, int maxNodes)
    {
        return store.persistCrawl(connection, path, nodes, store.generation(connection), "fp", T0, LATER, maxNodes)
                .join();
    }

    private List<MetadataNode> read(String connection, List<String> path, int depth)
    {
        return store.readLevel(connection, path, depth)
                .map(StoredLevel::nodes)
                .orElse(null);
    }

    @Test
    void stores_a_level_in_crawl_order_with_names_containing_dots_slashes_and_case()
    {
        persist("c1", List.of(), List.of(database("sales", collection("orders.2026/q1", true), collection("Orders", false)), database("Sales")), 100);

        List<MetadataNode> roots = read("c1", List.of(), 2);
        assertEquals(List.of("sales", "Sales"), roots.stream()
                .map(MetadataNode::name)
                .toList());
        List<MetadataNode> collections = roots.get(0)
                .children();
        assertEquals(List.of("orders.2026/q1", "Orders"), collections.stream()
                .map(MetadataNode::name)
                .toList());
        assertTrue(collections.get(0)
                .crawlable());
        assertEquals(10, ((Number) collections.get(0)
                .attributes()
                .get("documents")).intValue());
        // Depth 1 is only the level
        assertTrue(read("c1", List.of(), 1).get(0)
                .children()
                .isEmpty());

        LevelRecord level = store.readLevelRecord("c1", List.of())
                .orElseThrow();
        assertEquals(4, level.nodeCount());
        assertEquals(T0, level.lastSuccessAt());
        assertEquals(LATER, level.nextDueAt());
        assertEquals(1L, level.revision());
        assertEquals("fp", store.readMeta("c1")
                .orElseThrow()
                .fingerprint());
    }

    @Test
    void keeps_a_crawlable_nodes_children_from_its_own_level_across_root_crawls()
    {
        List<MetadataNode> root = List.of(database("sales", collection("orders", true)));
        persist("c1", List.of(), root, 100);
        persist("c1", List.of("sales", "orders"), List.of(field("id", "int"), field("total", "double")), 100);
        persist("c1", List.of(), root, 100);

        List<MetadataNode> orders = read("c1", List.of(), 3).get(0)
                .children()
                .get(0)
                .children();
        assertEquals(List.of("id", "total"), orders.stream()
                .map(MetadataNode::name)
                .toList());
        assertEquals(List.of("id", "total"), read("c1", List.of("sales", "orders"), 1).stream()
                .map(MetadataNode::name)
                .toList());
    }

    @Test
    void a_complete_crawl_removes_what_disappeared_with_its_subtree_and_levels()
    {
        persist("c1", List.of(), List.of(database("sales", collection("orders", true), collection("returns", true))), 100);
        persist("c1", List.of("sales", "orders"), List.of(field("id", "int")), 100);
        store.recordUsage("c1", List.of("sales", "orders"), T0)
                .join();

        MetadataStore.PersistResult result = persist("c1", List.of(), List.of(database("sales", collection("returns", true))), 100);

        assertTrue(result.changed());
        assertEquals(List.of("returns"), read("c1", List.of(), 2).get(0)
                .children()
                .stream()
                .map(MetadataNode::name)
                .toList());
        assertTrue(store.readLevel("c1", List.of("sales", "orders"), 1)
                .isEmpty());
        assertEquals(List.of(List.of()), store.readLevels("c1")
                .stream()
                .map(LevelRecord::path)
                .toList());
    }

    @Test
    void a_truncated_crawl_keeps_the_first_nodes_breadth_first_and_deletes_nothing()
    {
        persist("c1", List.of(), List.of(database("old")), 100);

        List<MetadataNode> many = new ArrayList<>();
        for (int i = 0; i < 5; i++)
        {
            many.add(database("db" + i, collection("a", false), collection("b", false)));
        }
        MetadataStore.PersistResult result = persist("c1", List.of(), many, 6);

        assertTrue(result.level()
                .truncated());
        List<MetadataNode> roots = read("c1", List.of(), 2);
        // The five databases first (breadth first), then one collection; "old" stays, since a truncated crawl isn't complete
        assertEquals(List.of("db0", "db1", "db2", "db3", "db4", "old"), roots.stream()
                .map(MetadataNode::name)
                .sorted()
                .toList());
        assertEquals(1, roots.stream()
                .mapToInt(node -> node.children()
                        .size())
                .sum());
    }

    @Test
    void raises_the_revision_only_when_a_crawl_changes_what_is_stored()
    {
        List<MetadataNode> root = List.of(database("sales", collection("orders", false)));
        assertEquals(1L, persist("c1", List.of(), root, 100).level()
                .revision());
        assertEquals(1L, persist("c1", List.of(), root, 100).level()
                .revision());
        assertEquals(2L, persist("c1", List.of(), List.of(database("sales", collection("orders", true))), 100).level()
                .revision());
    }

    @Test
    void discards_a_crawl_of_an_older_generation_and_a_reset_keeps_the_pause()
    {
        persist("c1", List.of(), List.of(database("sales")), 100);
        store.setPaused("c1", true)
                .join();
        long crawlStarted = store.generation("c1");

        store.reset("c1")
                .join();
        MetadataStore.PersistResult late = store.persistCrawl("c1", List.of(), List.of(database("stale")), crawlStarted, "fp", T0, LATER, 100)
                .join();

        assertFalse(late.applied());
        assertTrue(store.readLevel("c1", List.of(), 1)
                .isEmpty());
        MetadataStore.Meta meta = store.readMeta("c1")
                .orElseThrow();
        assertTrue(meta.paused());
        assertNull(meta.fingerprint());
    }

    @Test
    void reads_never_create_a_file_and_clear_deletes_it()
    {
        assertTrue(store.readLevel("never", List.of(), 1)
                .isEmpty());
        assertTrue(store.readMeta("never")
                .isEmpty());
        assertEquals(0L, countFiles());

        persist("c1", List.of(), List.of(database("sales")), 100);
        assertEquals(1L, countFiles());
        store.clear("c1")
                .join();
        assertEquals(0L, countFiles());
        assertTrue(store.readLevel("c1", List.of(), 1)
                .isEmpty());
    }

    @Test
    void another_format_version_empties_the_file_and_keeps_its_pause()
    {
        persist("c1", List.of(), List.of(database("sales")), 100);
        store.setPaused("c1", true)
                .join();
        store.close();

        store = new MetadataStore(directory, 2, problems::add);
        // Before anything is written, a read never returns nodes of the old format
        assertTrue(store.readLevel("c1", List.of(), 1)
                .isEmpty());

        // Registration resets the file, keeping its pause
        store.prepareExisting();
        MetadataStore.Meta meta = store.readMeta("c1")
                .orElseThrow();
        assertEquals(2, meta.formatVersion());
        assertTrue(meta.paused());
        assertTrue(store.readLevels("c1")
                .isEmpty());
    }

    @Test
    void records_usage_only_of_the_root_and_levels_a_crawl_lists_as_crawlable()
    {
        // Nothing crawled yet: only the root
        assertNull(store.recordUsageIfListed("c1", List.of("sales", "orders"), T0)
                .join());
        assertNotNull(store.recordUsageIfListed("c1", List.of(), T0)
                .join());

        persist("c1", List.of(), List.of(database("sales", collection("orders", true), collection("logs", false))), 100);
        assertNotNull(store.recordUsageIfListed("c1", List.of("sales", "orders"), T0)
                .join());
        // A typo, a node that isn't crawlable, and a database that isn't a level
        assertNull(store.recordUsageIfListed("c1", List.of("sales", "ordrs"), T0)
                .join());
        assertNull(store.recordUsageIfListed("c1", List.of("sales", "logs"), T0)
                .join());
        assertNull(store.recordUsageIfListed("c1", List.of("sales"), T0)
                .join());
        assertEquals(java.util.Set.of(List.of(), List.of("sales", "orders")), store.readLevels("c1")
                .stream()
                .map(LevelRecord::path)
                .collect(java.util.stream.Collectors.toSet()));
    }

    @Test
    void records_usage_below_a_level_not_crawled_yet_or_past_a_truncated_crawl()
    {
        // Root -> databases (crawlable) -> tables: a table's use counts before its database is crawled
        persist("c1", List.of(), List.of(new MetadataNode("sales", "database", Map.of(), List.of(), true)), 100);
        assertNotNull(store.recordUsageIfListed("c1", List.of("sales", "orders"), T0)
                .join());
        // A database the root doesn't list is still a typo
        assertNull(store.recordUsageIfListed("c1", List.of("sails", "orders"), T0)
                .join());

        // Once the database is crawled, a table it doesn't list doesn't count
        persist("c1", List.of("sales"), List.of(collection("orders", true)), 100);
        assertNull(store.recordUsageIfListed("c1", List.of("sales", "ordrs"), T0)
                .join());

        // Past a truncated crawl nothing is known: it counts
        persist("c2", List.of(), List.of(database("sales", collection("a", true), collection("b", true))), 2);
        assertNotNull(store.recordUsageIfListed("c2", List.of("sales", "c"), T0)
                .join());
    }

    @Test
    void counts_usage_and_failures_per_level()
    {
        LevelRecord used = store.recordUsage("c1", List.of("sales", "orders"), T0)
                .join();
        assertEquals(0.3d, used.usageScore(), 1e-9);
        used = store.recordUsage("c1", List.of("sales", "orders"), T0)
                .join();
        assertEquals(0.6d, used.usageScore(), 1e-9);

        LevelRecord failed = store.recordFailure("c1", List.of("sales", "orders"), "timed out", store.generation("c1"), T0, LATER)
                .join();
        failed = store.recordFailure("c1", List.of("sales", "orders"), "timed out again", store.generation("c1"), LATER, LATER.plusSeconds(60))
                .join();
        assertEquals(2, failed.consecutiveFailures());
        assertEquals("timed out again", failed.lastError());
        assertEquals(0.6d, failed.usageScore(), 1e-9);

        LevelRecord succeeded = persist("c1", List.of("sales", "orders"), List.of(field("id", "int")), 100).level();
        assertEquals(0, succeeded.consecutiveFailures());
        assertNull(succeeded.lastError());
        assertNull(succeeded.lastFailureAt());
    }

    @Test
    void an_interrupted_reader_stops_waiting_without_closing_the_store() throws Exception
    {
        persist("c1", List.of(), List.of(database("sales")), 100);

        AtomicReference<Throwable> readerError = new AtomicReference<>();
        Thread reader = new Thread(() ->
        {
            Thread.currentThread()
                    .interrupt();
            try
            {
                store.readLevel("c1", List.of(), 1);
            }
            catch (Throwable e)
            {
                readerError.set(e);
            }
        });
        reader.start();
        reader.join();

        assertTrue(readerError.get() instanceof MetadataStore.MetadataStoreException);
        // The store still reads and writes
        assertEquals(List.of("sales"), read("c1", List.of(), 1).stream()
                .map(MetadataNode::name)
                .toList());
        persist("c1", List.of(), List.of(database("sales"), database("hr")), 100);
        assertEquals(2, read("c1", List.of(), 1).size());
    }

    @Test
    void deletes_a_corrupt_file_and_writes_again() throws Exception
    {
        persist("c1", List.of(), List.of(database("sales")), 100);
        store.close();
        try (var files = Files.list(directory))
        {
            Path file = files.filter(path -> path.toString()
                    .endsWith(".mv.db"))
                    .findFirst()
                    .orElseThrow();
            Files.write(file, new byte[4096]);
        }

        store = new MetadataStore(directory, 1, problems::add);
        boolean failedOnce = false;
        try
        {
            persist("c1", List.of(), List.of(database("hr")), 100);
        }
        catch (RuntimeException e)
        {
            failedOnce = true;
        }
        if (failedOnce)
        {
            persist("c1", List.of(), List.of(database("hr")), 100);
        }
        assertEquals(List.of("hr"), read("c1", List.of(), 1).stream()
                .map(MetadataNode::name)
                .toList());
        assertTrue(problems.stream()
                .anyMatch(problem -> problem.contains("was corrupt and is deleted")), problems.toString());
    }

    @Test
    void detects_corruption_in_the_middle_of_a_file_and_rebuilds_it() throws Exception
    {
        List<MetadataNode> many = new ArrayList<>();
        for (int i = 0; i < 3000; i++)
        {
            many.add(new MetadataNode("db" + i, "database", Map.of("padding", "x".repeat(200)), List.of(), false));
        }
        persist("c1", List.of(), many, 10_000);
        store.close();
        Path file = dataFile();
        byte[] bytes = Files.readAllBytes(file);
        for (int i = bytes.length / 3; i < bytes.length * 2 / 3; i++)
        {
            bytes[i] = 0;
        }
        Files.write(file, bytes);

        store = new MetadataStore(directory, 1, problems::add);
        for (int attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                persist("c1", List.of(), List.of(database("hr")), 10_000);
                break;
            }
            catch (RuntimeException e)
            {
                // A write that finds the corruption fails, and the file is deleted for the next one
            }
        }
        assertEquals(List.of("hr"), read("c1", List.of(), 1).stream()
                .map(MetadataNode::name)
                .toList());
        assertTrue(problems.stream()
                .anyMatch(problem -> problem.contains("was corrupt and is deleted")), problems.toString());
    }

    @Test
    void clear_deletes_a_file_that_doesnt_open() throws Exception
    {
        persist("c1", List.of(), List.of(database("sales")), 100);
        store.close();
        Files.write(dataFile(), new byte[4096]);

        store = new MetadataStore(directory, 1, problems::add);
        store.clear("c1")
                .join();

        assertEquals(0L, countFiles());
    }

    @Test
    void keeps_the_first_of_two_siblings_with_the_same_name_and_never_takes_a_prefix_for_a_parent()
    {
        persist("c1", List.of(), List.of(database("sales", collection("orders", false), collection("orders2", false), collection("orders", true))), 100);
        assertEquals(List.of("orders", "orders2"), read("c1", List.of(), 2).get(0)
                .children()
                .stream()
                .map(MetadataNode::name)
                .toList());
        assertFalse(read("c1", List.of(), 2).get(0)
                .children()
                .get(0)
                .crawlable());

        // "orders" disappears: "orders2", which starts the same, stays
        persist("c1", List.of(), List.of(database("sales", collection("orders2", false))), 100);
        assertEquals(List.of("orders2"), read("c1", List.of(), 2).get(0)
                .children()
                .stream()
                .map(MetadataNode::name)
                .toList());
    }

    @Test
    void a_callback_that_waits_on_the_store_doesnt_deadlock_it()
    {
        persist("c1", List.of(), List.of(database("sales")), 100);
        // Dependent stages don't run on the store's threads, so waiting on the same file's queue from one works
        store.recordUsage("c1", List.of("sales"), T0)
                .thenAccept(level -> store.setNextDue("c1", List.of("sales"), LATER)
                        .join())
                .orTimeout(10, java.util.concurrent.TimeUnit.SECONDS)
                .join();
        assertEquals(LATER, store.readLevelRecord("c1", List.of("sales"))
                .orElseThrow()
                .nextDueAt());
    }

    @Test
    void stores_times_to_the_microsecond_so_they_read_back_as_written()
    {
        Instant precise = Instant.parse("2026-12-01T10:00:00.1234567Z");
        store.recordUsage("c1", List.of("sales"), precise)
                .join();
        assertEquals(precise.truncatedTo(java.time.temporal.ChronoUnit.MICROS), store.readLevelRecord("c1", List.of("sales"))
                .orElseThrow()
                .lastUsedAt());
    }

    @Test
    void a_file_whose_tables_dont_exist_yet_reads_as_empty() throws Exception
    {
        // The first write creates the file before its tables; a read can land in between
        String hash = java.util.HexFormat.of()
                .formatHex(java.security.MessageDigest.getInstance("SHA-256")
                        .digest("c1".getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        try (java.sql.Connection connection = new org.h2.Driver().connect("jdbc:h2:file:" + directory.resolve(hash)
                .toAbsolutePath(), new java.util.Properties()))
        {
            assertTrue(connection.isValid(1));
        }

        assertTrue(store.readLevels("c1")
                .isEmpty());
        assertNull(read("c1", List.of(), 1));
        assertTrue(store.readLevelRecord("c1", List.of())
                .isEmpty());
        assertTrue(store.find("c1", com.queryeer.backend.api.metadata.MetadataQuery.all())
                .isEmpty());
        assertTrue(problems.isEmpty(), problems.toString());
    }

    @Test
    void rebuilds_tables_of_an_older_store_schema_and_keeps_the_pause() throws Exception
    {
        String hash = java.util.HexFormat.of()
                .formatHex(java.security.MessageDigest.getInstance("SHA-256")
                        .digest("c1".getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        try (java.sql.Connection connection = new org.h2.Driver().connect("jdbc:h2:file:" + directory.resolve(hash)
                .toAbsolutePath(), new java.util.Properties()); java.sql.Statement statement = connection.createStatement())
        {
            // The tables of a build before the store had a schema version: no name_lower or depth
            statement.execute("create table meta(id int primary key, format_version int not null, connection_id varchar not null, fingerprint varchar, paused boolean not null default false)");
            statement.execute("insert into meta values (1, 1, 'c1', 'fp', true)");
            statement.execute("create table node(path_key varchar primary key, parent_key varchar not null, level_key varchar not null, ord int not null, name varchar not null, "
                              + "kind varchar not null, attributes_json clob, crawlable boolean not null, content_hash varchar not null, last_seen_run bigint not null)");
            statement.execute("insert into node values ('[\"old\"]', '[]', '[]', 0, 'old', 'database', '{}', false, 'x', 1)");
        }

        assertTrue(store.find("c1", com.queryeer.backend.api.metadata.MetadataQuery.all())
                .isEmpty());
        persist("c1", List.of(), List.of(database("sales")), 100);

        assertEquals(List.of("sales"), read("c1", List.of(), 1).stream()
                .map(MetadataNode::name)
                .toList());
        assertEquals(1, store.find("c1", com.queryeer.backend.api.metadata.MetadataQuery.all()
                .withNamePrefix("SA"))
                .size());
        assertTrue(store.readMeta("c1")
                .orElseThrow()
                .paused());
    }

    @Test
    void lists_its_files_with_their_connection_ids_in_clear()
    {
        persist("conn/one", List.of(), List.of(database("sales")), 100);
        persist("conn two", List.of(), List.of(database("hr")), 100);

        assertEquals(List.of("conn two", "conn/one"), store.listFiles()
                .stream()
                .map(MetadataStore.Meta::connectionId)
                .sorted()
                .toList());
    }

    private Path dataFile() throws Exception
    {
        try (var files = Files.list(directory))
        {
            return files.filter(path -> path.toString()
                    .endsWith(".mv.db"))
                    .findFirst()
                    .orElseThrow();
        }
    }

    private long countFiles()
    {
        try (var files = Files.list(directory))
        {
            return files.filter(path -> path.toString()
                    .endsWith(".mv.db"))
                    .count();
        }
        catch (Exception e)
        {
            return 0L;
        }
    }
}
