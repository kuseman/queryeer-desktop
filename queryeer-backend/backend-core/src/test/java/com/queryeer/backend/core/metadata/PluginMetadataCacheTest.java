package com.queryeer.backend.core.metadata;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.queryeer.backend.api.EventBus;
import com.queryeer.backend.api.Events;
import com.queryeer.backend.api.LoggerService;
import com.queryeer.backend.api.PluginActionHandler;
import com.queryeer.backend.api.SecuritySessionClosedException;
import com.queryeer.backend.api.metadata.MetadataCache;
import com.queryeer.backend.api.metadata.MetadataCachePolicy;
import com.queryeer.backend.api.metadata.MetadataChange;
import com.queryeer.backend.api.metadata.MetadataCrawlOutcome;
import com.queryeer.backend.api.metadata.MetadataCrawler;
import com.queryeer.backend.api.metadata.MetadataLevelState;
import com.queryeer.backend.api.metadata.MetadataLevelStatus;
import com.queryeer.backend.api.metadata.MetadataMatch;
import com.queryeer.backend.api.metadata.MetadataNode;
import com.queryeer.backend.api.metadata.MetadataQuery;
import com.queryeer.backend.api.metadata.MetadataSnapshot;

class PluginMetadataCacheTest
{
    private static final Instant T0 = Instant.parse("2026-12-01T10:00:00Z");

    @TempDir
    Path directory;

    private final MutableClock clock = new MutableClock(T0);
    private final FakeCrawler crawler = new FakeCrawler();
    private final List<String> warnings = new CopyOnWriteArrayList<>();
    private final TestEvents events = new TestEvents();
    private final Map<String, PluginActionHandler> actions = new ConcurrentHashMap<>();
    private final List<MetadataChange> sent = new CopyOnWriteArrayList<>();
    private MetadataCacheService service;
    private PluginMetadataCache cache;

    @AfterEach
    void close()
    {
        crawler.release();
        if (service != null)
        {
            service.close();
        }
    }

    @Test
    void keeps_every_connections_root_fresh_and_crawls_it_again_when_due()
    {
        crawler.connections("c1", "c2");
        crawler.answer("c1", List.of(), () -> List.of(database("sales"), database("hr")));
        crawler.answer("c2", List.of(), () -> List.of(database("ops")));
        start(MetadataCachePolicy.defaults());

        tickAndWait();
        assertEquals(List.of("sales", "hr"), names(cache.snapshot("c1", List.of(), 1)
                .orElseThrow()
                .nodes()));
        assertEquals(MetadataLevelState.FRESH, cache.status("c2")
                .get(0)
                .state());

        // Not due yet
        tickAndWait();
        assertEquals(1, crawler.calls("c1", List.of()));

        clock.advance(Duration.ofMinutes(3));
        tickAndWait();
        assertEquals(2, crawler.calls("c1", List.of()));
    }

    @Test
    void crawls_a_level_below_the_root_only_once_it_is_used()
    {
        crawler.connections("c1");
        crawler.answer("c1", List.of(), () -> List.of(database("sales", collection("orders"))));
        crawler.answer("c1", List.of("sales", "orders"), () -> List.of(field("id"), field("total")));
        start(MetadataCachePolicy.defaults());

        tickAndWait();
        assertEquals(0, crawler.calls("c1", List.of("sales", "orders")));

        cache.recordUsage("c1", List.of("sales", "orders"));
        waitFor(() -> cache.status("c1")
                .size() == 2);
        tickAndWait();
        assertEquals(1, crawler.calls("c1", List.of("sales", "orders")));
        MetadataNode orders = cache.snapshot("c1", List.of(), 3)
                .orElseThrow()
                .nodes()
                .get(0)
                .children()
                .get(0);
        assertEquals(List.of("id", "total"), names(orders.children()));
    }

    @Test
    void ignores_the_use_of_a_level_the_cache_doesnt_list()
    {
        crawler.connections("c1");
        crawler.answer("c1", List.of(), () -> List.of(database("sales", collection("orders"))));
        crawler.answer("c1", List.of("sales", "orders"), () -> List.of(field("id")));
        start(MetadataCachePolicy.defaults());

        // Before the root lists it: ignored, and not throttled, so the use after the root's crawl counts
        cache.recordUsage("c1", List.of("sales", "orders"));
        tickAndWait();
        cache.recordUsage("c1", List.of("sales", "ordrs"));
        cache.recordUsage("c1", List.of("sales", "orders"));
        // Uses of a file are stored in order, so the typo was handled once orders shows
        waitFor(() -> cache.status("c1")
                .size() == 2);
        assertEquals(List.of(List.of(), List.of("sales", "orders")), cache.status("c1")
                .stream()
                .map(MetadataLevelStatus::path)
                .toList());
    }

    @Test
    void backs_off_failures_and_crawls_only_the_root_of_an_unhealthy_connection()
    {
        crawler.connections("c1");
        AtomicBoolean down = new AtomicBoolean();
        crawler.answer("c1", List.of(), () ->
        {
            if (down.get())
            {
                throw new IllegalStateException("connection refused");
            }
            return List.of(database("sales", collection("orders")));
        });
        crawler.answer("c1", List.of("sales", "orders"), () -> List.of(field("id")));
        start(MetadataCachePolicy.defaults());
        tickAndWait();
        cache.recordUsage("c1", List.of("sales", "orders"));
        waitFor(() -> cache.status("c1")
                .size() == 2);
        tickAndWait();
        assertEquals(1, crawler.calls("c1", List.of("sales", "orders")));

        down.set(true);
        clock.advance(Duration.ofMinutes(3));
        tickAndWait();
        MetadataLevelStatus root = cache.status("c1")
                .get(0);
        assertEquals(MetadataLevelState.FAILED, root.state());
        assertEquals(1, root.consecutiveFailures());
        assertTrue(root.lastError()
                .contains("connection refused"), root.lastError());
        // Backed off: 4 minutes after the failure, not 2
        Instant backedOff = clock.instant()
                .plus(Duration.ofMinutes(3));
        assertTrue(root.nextDueAt()
                .isAfter(backedOff), String.valueOf(root.nextDueAt()));

        clock.advance(Duration.ofMinutes(5));
        tickAndWait();
        assertEquals(2, cache.status("c1")
                .get(0)
                .consecutiveFailures());
        // Unhealthy until a root crawl succeeds: no background crawls of its other levels
        assertEquals(MetadataLevelState.UNHEALTHY, cache.status("c1")
                .get(1)
                .state());
        // The state is the connection's; the level's own last crawl still succeeded
        assertEquals(MetadataCrawlOutcome.SUCCEEDED, cache.status("c1")
                .get(1)
                .lastCrawl());
        assertEquals(MetadataCrawlOutcome.FAILED, cache.status("c1")
                .get(0)
                .lastCrawl());

        // Also once the root's next attempt comes, and the used level is due as well
        clock.advance(Duration.ofHours(7));
        tickAndWait();
        assertEquals(3, cache.status("c1")
                .get(0)
                .consecutiveFailures());
        assertEquals(1, crawler.calls("c1", List.of("sales", "orders")));
        assertEquals(MetadataLevelState.UNHEALTHY, cache.status("c1")
                .get(1)
                .state());

        // An explicit refresh still runs, and answers with the stored nodes and the failure
        MetadataSnapshot refreshed = cache.refresh("c1", List.of(), true)
                .orElseThrow();
        assertEquals(List.of("sales"), names(refreshed.nodes()));
        assertEquals(MetadataLevelState.FAILED, refreshed.status()
                .state());
        assertEquals(4, refreshed.status()
                .consecutiveFailures());

        // A root success makes it healthy again
        down.set(false);
        cache.refresh("c1", List.of(), true);
        assertEquals(MetadataLevelState.DUE, cache.status("c1")
                .get(1)
                .state());
    }

    @Test
    void a_crawl_that_ignores_the_timeout_frees_its_slot_and_marks_its_connection_not_responding() throws Exception
    {
        crawler.connections("slow", "fast");
        CountDownLatch release = new CountDownLatch(1);
        crawler.answer("slow", List.of(), () ->
        {
            // Ignores interrupts until released
            while (true)
            {
                try
                {
                    if (release.await(10, TimeUnit.SECONDS))
                    {
                        return List.of(database("late"));
                    }
                }
                catch (InterruptedException e)
                {
                    // Ignored, on purpose
                }
            }
        });
        crawler.answer("fast", List.of(), () -> List.of(database("ops")));
        start(MetadataCachePolicy.defaults()
                .withCrawlTimeout(Duration.ofMillis(300))
                .withMaxParallelCrawls(1));

        cache.tick();
        waitFor(() -> crawler.calls("slow", List.of()) == 1);
        // The slot is freed at the timeout: the other connection crawls on the next tick
        waitFor(() -> cache.status("slow")
                .get(0)
                .consecutiveFailures() == 1);
        assertTrue(cache.status("slow")
                .get(0)
                .lastError()
                .contains("Timed out"));
        tickAndWait();
        assertEquals(1, crawler.calls("fast", List.of()));

        clock.advance(PluginMetadataCache.NOT_RESPONDING_AFTER.plusSeconds(1));
        assertTrue(cache.notResponding("slow"));
        // Never crawled again while its thread runs, even when due
        clock.advance(Duration.ofHours(1));
        cache.tick();
        assertEquals(1, crawler.calls("slow", List.of()));

        release.countDown();
        waitFor(() -> !cache.notResponding("slow"));
        // Its late result was discarded
        assertTrue(cache.snapshot("slow", List.of(), 1)
                .isEmpty());
    }

    @Test
    void an_explicit_refresh_runs_while_every_background_slot_is_busy()
    {
        crawler.connections("busy", "other");
        CountDownLatch release = new CountDownLatch(1);
        crawler.answer("busy", List.of(), () ->
        {
            release.await(10, TimeUnit.SECONDS);
            return List.of(database("sales"));
        });
        crawler.answer("other", List.of(), () -> List.of(database("ops")));
        start(MetadataCachePolicy.defaults()
                .withMaxParallelCrawls(1));
        crawler.connections("busy");
        cache.tick();
        waitFor(() -> crawler.calls("busy", List.of()) == 1);

        MetadataSnapshot snapshot = cache.refresh("other", List.of(), true)
                .orElseThrow();
        assertEquals(List.of("ops"), names(snapshot.nodes()));
        release.countDown();
    }

    @Test
    void skips_a_vault_locked_crawl_without_counting_it_and_crawls_it_once_the_vault_opens()
    {
        crawler.connections("c1");
        AtomicBoolean locked = new AtomicBoolean(true);
        crawler.answer("c1", List.of(), () ->
        {
            if (locked.get())
            {
                // Wrapped, as plugin code may do
                throw new IllegalStateException("resolving the password", new SecuritySessionClosedException("The vault is locked"));
            }
            return List.of(database("sales"));
        });
        start(MetadataCachePolicy.defaults());

        tickAndWait();
        MetadataLevelStatus root = cache.status("c1")
                .get(0);
        assertEquals(MetadataLevelState.VAULT_LOCKED, root.state());
        assertEquals(MetadataCrawlOutcome.VAULT_LOCKED, root.lastCrawl());
        assertEquals(0, root.consecutiveFailures());
        tickAndWait();
        assertEquals(1, crawler.calls("c1", List.of()));
        // The user asked: the exception comes through, so the frontend asks to unlock
        assertThrows(SecuritySessionClosedException.class, () -> cache.refresh("c1", List.of(), true));

        locked.set(false);
        events.publish(Events.SECURITY_SESSION_OPENED, Map.of());
        tickAndWait();
        assertEquals(List.of("sales"), names(cache.snapshot("c1", List.of(), 1)
                .orElseThrow()
                .nodes()));
        assertEquals(MetadataCrawlOutcome.SUCCEEDED, cache.status("c1")
                .get(0)
                .lastCrawl());
    }

    @Test
    void a_paused_connection_gets_no_background_crawls_and_stays_paused_after_a_restart() throws Exception
    {
        crawler.connections("c1");
        crawler.answer("c1", List.of(), () -> List.of(database("sales")));
        start(MetadataCachePolicy.defaults());
        cache.setPaused("c1", true)
                .get(10, TimeUnit.SECONDS);
        tickAndWait();
        assertEquals(0, crawler.calls("c1", List.of()));
        assertEquals(MetadataLevelState.PAUSED, cache.status("c1")
                .get(0)
                .state());
        assertEquals(MetadataCrawlOutcome.NONE, cache.status("c1")
                .get(0)
                .lastCrawl());

        // An explicit refresh still runs
        assertEquals(List.of("sales"), names(cache.refresh("c1", List.of(), true)
                .orElseThrow()
                .nodes()));
        assertEquals(MetadataCrawlOutcome.SUCCEEDED, cache.status("c1")
                .get(0)
                .lastCrawl());

        service.close();
        start(MetadataCachePolicy.defaults());
        clock.advance(Duration.ofHours(1));
        tickAndWait();
        assertEquals(1, crawler.calls("c1", List.of()));
        assertTrue(cache.paused("c1"));
    }

    @Test
    void a_crawl_that_finds_the_vault_locked_after_it_opened_doesnt_mark_its_level() throws Exception
    {
        crawler.connections("c1");
        CountDownLatch opened = new CountDownLatch(1);
        AtomicBoolean locked = new AtomicBoolean(true);
        crawler.answer("c1", List.of(), () ->
        {
            if (locked.get())
            {
                // The secret was resolved while the vault was locked; the vault opens before the crawl ends
                opened.await(10, TimeUnit.SECONDS);
                throw new SecuritySessionClosedException("The vault is locked");
            }
            return List.of(database("sales"));
        });
        start(MetadataCachePolicy.defaults());

        cache.tick();
        waitFor(() -> crawler.calls("c1", List.of()) == 1);
        events.publish(Events.SECURITY_SESSION_OPENED, Map.of());
        locked.set(false);
        opened.countDown();
        waitFor(cache::idle);

        assertEquals(MetadataLevelState.DUE, cache.status("c1")
                .get(0)
                .state());
        tickAndWait();
        assertEquals(List.of("sales"), names(cache.snapshot("c1", List.of(), 1)
                .orElseThrow()
                .nodes()));
    }

    @Test
    void clear_forgets_the_pause_and_reads_after_close_are_empty() throws Exception
    {
        crawler.connections("c1");
        crawler.answer("c1", List.of(), () -> List.of(database("sales")));
        start(MetadataCachePolicy.defaults());
        cache.setPaused("c1", true)
                .get(10, TimeUnit.SECONDS);
        assertTrue(cache.paused("c1"));

        cache.clearConnection("c1")
                .get(10, TimeUnit.SECONDS);
        assertFalse(cache.paused("c1"));
        tickAndWait();
        assertTrue(cache.snapshot("c1", List.of(), 1)
                .isPresent());

        service.closePlugin("test.plugin");
        assertTrue(cache.snapshot("c1", List.of(), 1)
                .isEmpty());
        assertTrue(cache.find("c1", MetadataQuery.all())
                .isEmpty());
    }

    @Test
    void lists_and_clears_the_cache_of_a_plugin_that_is_no_longer_active()
    {
        crawler.connections("c1");
        crawler.answer("c1", List.of(), () -> List.of(database("sales")));
        start(MetadataCachePolicy.defaults());
        tickAndWait();
        List<Map<String, Object>> active = service.list(null, null, pluginId -> "Test plugin");
        assertEquals(true, active.get(0)
                .get("active"));
        assertTrue((long) active.get(0)
                .get("diskBytes") > 0, "the file's size on disk");

        service.closePlugin("test.plugin");
        List<Map<String, Object>> inactive = service.list(null, null, pluginId -> null);
        assertEquals(1, inactive.size());
        assertEquals(false, inactive.get(0)
                .get("active"));
        assertEquals(false, inactive.get(0)
                .get("installed"));
        assertEquals("c1", inactive.get(0)
                .get("connectionId"));
        assertEquals(1, ((List<?>) inactive.get(0)
                .get("levels")).size());
        assertTrue((long) inactive.get(0)
                .get("diskBytes") > 0, "read from the folder too");
        assertThrows(IllegalArgumentException.class, () -> service.setPaused("test.plugin", "c1", true));

        service.clear("test.plugin", "c1");
        assertTrue(service.list(null, null, pluginId -> null)
                .isEmpty());
    }

    @Test
    void lists_an_inactive_hashed_folder_under_its_plugins_id_and_never_opens_a_busy_one()
    {
        crawler.connections("c1");
        crawler.answer("c1", List.of(), () -> List.of(database("sales")));
        start(MetadataCachePolicy.defaults());
        PluginMetadataCache odd = (PluginMetadataCache) service.forPlugin("Odd plugin/1", null, (action, handler) ->
        {
        })
                .register(crawler, MetadataCachePolicy.defaults());
        odd.tick();
        waitFor(odd::idle);
        assertTrue(java.nio.file.Files.exists(service.pluginDirectory("Odd plugin/1")
                .resolve("plugin-id.txt")));
        // The same name the app's uninstall deletes (plugin-inventory-service.test.ts)
        assertEquals("4476c01a23e6186a05fced05089f00e5e006812b83096b6e36cda520d96d3d5e", service.pluginDirectory("Odd plugin/1")
                .getFileName()
                .toString());

        service.closePlugin("Odd plugin/1");
        List<Map<String, Object>> entries = service.list(null, null, pluginId -> "Odd plugin/1".equals(pluginId) ? "Odd"
                : null);
        Map<String, Object> inactive = entries.stream()
                .filter(entry -> Boolean.FALSE.equals(entry.get("active")))
                .findFirst()
                .orElseThrow();
        assertEquals("Odd plugin/1", inactive.get("pluginId"));
        assertEquals("Odd", inactive.get("pluginTitle"));
        assertEquals(true, inactive.get("installed"));
        // The active plugin's folder is listed from its cache only, never opened from outside
        assertEquals(1, entries.stream()
                .filter(entry -> "test.plugin".equals(entry.get("pluginId")))
                .count());
        assertThrows(IllegalArgumentException.class, () -> service.setPaused("Odd plugin/1", "c1", true));
        service.clear("Odd plugin/1", "c1");
        assertTrue(service.list("Odd plugin/1", null, pluginId -> null)
                .isEmpty());
    }

    @Test
    void a_changed_fingerprint_empties_the_connections_cache()
    {
        crawler.connections("c1");
        crawler.fingerprint = "cluster-a";
        crawler.answer("c1", List.of(), () -> List.of(database(crawler.fingerprint.equals("cluster-a") ? "old"
                : "new")));
        start(MetadataCachePolicy.defaults());
        tickAndWait();
        assertEquals(List.of("old"), names(cache.snapshot("c1", List.of(), 1)
                .orElseThrow()
                .nodes()));

        crawler.fingerprint = "cluster-b";
        cache.tick();
        waitFor(() -> cache.snapshot("c1", List.of(), 1)
                .isEmpty()
                || names(cache.snapshot("c1", List.of(), 1)
                        .orElseThrow()
                        .nodes()).equals(List.of("new")));
        tickAndWait();
        assertEquals(List.of("new"), names(cache.snapshot("c1", List.of(), 1)
                .orElseThrow()
                .nodes()));

        // An unknown fingerprint keeps the cache
        crawler.fingerprint = null;
        tickAndWait();
        assertTrue(cache.snapshot("c1", List.of(), 1)
                .isPresent());
    }

    @Test
    void deletes_a_connection_missing_for_ten_minutes()
    {
        crawler.connections("c1", "c2");
        crawler.answer("c1", List.of(), () -> List.of(database("sales")));
        crawler.answer("c2", List.of(), () -> List.of(database("ops")));
        start(MetadataCachePolicy.defaults());
        tickAndWait();

        crawler.connections("c1");
        clock.advance(Duration.ofMinutes(2));
        tickAndWait();
        clock.advance(Duration.ofMinutes(5));
        tickAndWait();
        assertTrue(cache.snapshot("c2", List.of(), 1)
                .isPresent());

        clock.advance(Duration.ofMinutes(6));
        cache.tick();
        waitFor(() -> cache.snapshot("c2", List.of(), 1)
                .isEmpty());
        assertTrue(cache.snapshot("c1", List.of(), 1)
                .isPresent());
    }

    @Test
    void tells_listeners_whether_a_crawl_changed_the_nodes()
    {
        crawler.connections("c1");
        crawler.answer("c1", List.of(), () -> List.of(database("sales")));
        start(MetadataCachePolicy.defaults());
        List<MetadataChange> heard = new CopyOnWriteArrayList<>();
        cache.addListener(heard::add);

        tickAndWait();
        waitFor(() -> heard.stream()
                .anyMatch(MetadataChange::nodesChanged));
        assertEquals(MetadataLevelState.CRAWLING, heard.get(0)
                .status()
                .state());

        heard.clear();
        clock.advance(Duration.ofMinutes(3));
        tickAndWait();
        waitFor(() -> heard.size() >= 2);
        assertFalse(heard.stream()
                .anyMatch(MetadataChange::nodesChanged));
        // The frontends get the same changes
        assertFalse(sent.isEmpty());
    }

    @Test
    void finds_nodes_by_kind_and_name_ignoring_case_at_any_depth()
    {
        crawler.connections("c1");
        crawler.answer("c1", List.of(), () -> List.of(database("Sales", table("Orders"), table("order_lines"), table("orderXlines")), database("hr", table("orders"))));
        start(MetadataCachePolicy.defaults());
        tickAndWait();

        List<MetadataMatch> matches = cache.find("c1", MetadataQuery.all()
                .withKinds("table")
                .withNamePrefix("ORDER"));
        assertEquals(List.of(List.of("Sales", "order_lines"), List.of("Sales", "Orders"), List.of("hr", "orders"), List.of("Sales", "orderXlines")), matches.stream()
                .map(MetadataMatch::path)
                .toList());
        // Wildcards in the prefix are plain characters
        assertEquals(List.of("order_lines"), cache.find("c1", MetadataQuery.all()
                .withNamePrefix("order_"))
                .stream()
                .map(match -> match.node()
                        .name())
                .toList());
        assertEquals(List.of(List.of("Sales", "Orders")), cache.find("c1", MetadataQuery.all()
                .withUnder(List.of("Sales"))
                .withName("orders"))
                .stream()
                .map(MetadataMatch::path)
                .toList());
        assertEquals(2, cache.find("c1", MetadataQuery.all()
                .withKinds("database"))
                .size());
        assertEquals(1, cache.find("c1", MetadataQuery.all()
                .withLimit(1))
                .size());
    }

    @Test
    void its_frontend_actions_crawl_a_missing_level_on_expand_and_find_nodes() throws Exception
    {
        crawler.connections("c1");
        crawler.answer("c1", List.of(), () -> List.of(database("sales", collection("orders"))));
        crawler.answer("c1", List.of("sales", "orders"), () -> List.of(field("id")));
        start(MetadataCachePolicy.defaults());
        // The root lists the collection, as when the user expands it in a view
        tickAndWait();

        Object snapshot = actions.get("metadata.snapshot")
                .invoke(Map.of("connectionId", "c1", "path", List.of("sales", "orders"), "crawlIfMissing", true));
        Map<?, ?> json = (Map<?, ?>) snapshot;
        assertEquals("id", ((Map<?, ?>) ((List<?>) json.get("nodes")).get(0)).get("name"));
        assertEquals("fresh", ((Map<?, ?>) json.get("status")).get("state"));
        // It got a usage score, so the background keeps it fresh
        assertTrue(cache.status("c1")
                .stream()
                .anyMatch(status -> status.path()
                        .equals(List.of("sales", "orders"))
                        && status.usageScore() > 0d));

        Object found = actions.get("metadata.find")
                .invoke(Map.of("connectionId", "c1", "name", "ID", "kinds", List.of("field")));
        assertEquals(List.of("sales", "orders", "id"), ((Map<?, ?>) ((List<?>) found).get(0)).get("path"));
        assertThrows(IllegalArgumentException.class, () -> actions.get("metadata.find")
                .invoke(Map.of("name", "x")));
        assertTrue(actions.keySet()
                .containsAll(List.of("metadata.snapshot", "metadata.refresh", "metadata.usage", "metadata.status", "metadata.find")));
    }

    @Test
    void refuses_a_second_registration_and_one_after_the_plugin_closed()
    {
        crawler.connections();
        start(MetadataCachePolicy.defaults());
        var registry = service.forPlugin("test.plugin", null, actions::put);
        assertThrows(IllegalStateException.class, () -> registry.register(crawler, MetadataCachePolicy.defaults()));

        service.closePlugin("test.plugin");
        assertThrows(IllegalStateException.class, () -> registry.register(crawler, MetadataCachePolicy.defaults()));
        assertTrue(service.cache("test.plugin")
                .isEmpty());
    }

    // Helpers

    private void start(MetadataCachePolicy policy)
    {
        actions.clear();
        service = new MetadataCacheService(directory, events, new TestLogger(warnings), clock, false);
        service.setChangeSink((pluginId, change) -> sent.add(change));
        MetadataCache registered = service.forPlugin("test.plugin", null, actions::put)
                .register(crawler, policy);
        cache = (PluginMetadataCache) registered;
        assertNotNull(cache);
    }

    private void tickAndWait()
    {
        cache.tick();
        waitFor(cache::idle);
    }

    private static void waitFor(BooleanSupplier condition)
    {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (!condition.getAsBoolean())
        {
            if (System.nanoTime() > deadline)
            {
                throw new AssertionError("Timed out waiting");
            }
            try
            {
                Thread.sleep(10);
            }
            catch (InterruptedException e)
            {
                throw new AssertionError(e);
            }
        }
    }

    private static List<String> names(List<MetadataNode> nodes)
    {
        return nodes.stream()
                .map(MetadataNode::name)
                .toList();
    }

    private static MetadataNode database(String name, MetadataNode... children)
    {
        return new MetadataNode(name, "database", Map.of(), List.of(children), false);
    }

    private static MetadataNode collection(String name)
    {
        return new MetadataNode(name, "collection", Map.of(), List.of(), true);
    }

    private static MetadataNode table(String name)
    {
        return MetadataNode.leaf(name, "table", Map.of());
    }

    private static MetadataNode field(String name)
    {
        return MetadataNode.leaf(name, "field", Map.of("type", "string"));
    }

    @FunctionalInterface
    interface Answer
    {
        List<MetadataNode> crawl() throws Exception;
    }

    static final class FakeCrawler implements MetadataCrawler
    {
        private volatile List<String> connectionIds = List.of();
        private final Map<String, Answer> answers = new ConcurrentHashMap<>();
        private final Map<String, Integer> calls = new ConcurrentHashMap<>();
        private final List<CountDownLatch> latches = Collections.synchronizedList(new ArrayList<>());
        volatile String fingerprint;

        void connections(String... ids)
        {
            connectionIds = List.of(ids);
        }

        void answer(String connectionId, List<String> path, Answer answer)
        {
            answers.put(connectionId + MetadataPaths.key(path), answer);
        }

        int calls(String connectionId, List<String> path)
        {
            return calls.getOrDefault(connectionId + MetadataPaths.key(path), 0);
        }

        void release()
        {
            latches.forEach(CountDownLatch::countDown);
        }

        @Override
        public int formatVersion()
        {
            return 1;
        }

        @Override
        public List<String> connectionIds()
        {
            return connectionIds;
        }

        @Override
        public String connectionFingerprint(String connectionId)
        {
            return fingerprint;
        }

        @Override
        public List<MetadataNode> crawl(String connectionId, List<String> path) throws Exception
        {
            String key = connectionId + MetadataPaths.key(path);
            calls.merge(key, 1, Integer::sum);
            Answer answer = answers.get(key);
            if (answer == null)
            {
                throw new IllegalStateException("No answer for " + key);
            }
            return answer.crawl();
        }
    }

    static final class MutableClock extends Clock
    {
        private volatile Instant now;

        MutableClock(Instant now)
        {
            this.now = now;
        }

        void advance(Duration duration)
        {
            now = now.plus(duration);
        }

        @Override
        public Instant instant()
        {
            return now;
        }

        @Override
        public ZoneOffset getZone()
        {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone)
        {
            return this;
        }
    }

    static final class TestEvents implements EventBus
    {
        private final Map<String, List<Consumer<Object>>> listeners = new ConcurrentHashMap<>();

        @Override
        public void publish(String topic, Object event)
        {
            listeners.getOrDefault(topic, List.of())
                    .forEach(listener -> listener.accept(event));
        }

        @Override
        public void subscribe(String topic, Consumer<Object> listener)
        {
            listeners.computeIfAbsent(topic, _ -> new CopyOnWriteArrayList<>())
                    .add(listener);
        }
    }

    record TestLogger(List<String> warnings) implements LoggerService
    {
        @Override
        public void info(String message)
        {
        }

        @Override
        public void warn(String message)
        {
            warnings.add(message);
        }

        @Override
        public void error(String message, Throwable error)
        {
            warnings.add(message);
        }
    }
}
