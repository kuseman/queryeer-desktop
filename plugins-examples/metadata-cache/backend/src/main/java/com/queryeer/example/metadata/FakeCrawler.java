package com.queryeer.example.metadata;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

import com.queryeer.backend.api.SecuritySessionClosedException;
import com.queryeer.backend.api.metadata.MetadataCrawler;
import com.queryeer.backend.api.metadata.MetadataNode;

/**
 * A crawler of made-up document databases. Each connection shows one thing the Metadata panel handles:
 * <ul>
 * <li>{@code shop}: works; databases, collections (crawlable) and their fields, nested fields included. A collection named after the current 2-minute window comes and goes, so crawls change
 * nodes.</li>
 * <li>{@code flaky}: the root fails twice in every three crawls: failed, then unhealthy, then fresh again.</li>
 * <li>{@code slow}: every other root crawl takes longer than the crawl timeout and ignores the interrupt for a while: timed out, and not responding until its thread ends.</li>
 * <li>{@code locked}: needs the vault: vault locked until the vault opens after the plugin started (unlock it, or lock and unlock it), then crawled like
 * {@code shop}. Without a vault set up it stays locked.</li>
 * <li>{@code big}: a database with more collections than the policy keeps: truncated.</li>
 * <li>{@code temporary}: listed for the first 3 minutes only; its cache is deleted 10 minutes after.</li>
 * </ul>
 */
final class FakeCrawler implements MetadataCrawler
{
    private static final Duration TEMPORARY_FOR = Duration.ofMinutes(3);

    private final Instant started = Instant.now();
    private final Map<String, AtomicInteger> rootAttempts = new ConcurrentHashMap<>();
    /** Follows the vault's events; a real crawler finds out from materializeSecrets instead. */
    private volatile boolean vaultOpen;

    void vaultOpened(boolean open)
    {
        vaultOpen = open;
    }

    @Override
    public int formatVersion()
    {
        return 1;
    }

    @Override
    public List<String> connectionIds()
    {
        List<String> ids = new ArrayList<>(List.of("shop", "flaky", "slow", "locked", "big"));
        if (Duration.between(started, Instant.now())
                .compareTo(TEMPORARY_FOR) < 0)
        {
            ids.add("temporary");
        }
        return ids;
    }

    @Override
    public String connectionTitle(String connectionId)
    {
        return switch (connectionId)
        {
            case "shop" -> "Shop (works)";
            case "flaky" -> "Flaky (fails 2 of 3)";
            case "slow" -> "Slow (times out every other crawl)";
            case "locked" -> "Locked (needs the vault)";
            case "big" -> "Big (truncated)";
            case "temporary" -> "Temporary (goes away)";
            default -> connectionId;
        };
    }

    @Override
    public String connectionFingerprint(String connectionId)
    {
        // A real crawler hashes what the cache depends on, e.g. the endpoint and the username
        return "fake:" + connectionId;
    }

    @Override
    public List<MetadataNode> crawl(String connectionId, List<String> path) throws Exception
    {
        // A little latency, so the panel shows levels crawling
        Thread.sleep(300);
        if (path.isEmpty())
        {
            int attempt = rootAttempts.computeIfAbsent(connectionId, id -> new AtomicInteger())
                    .incrementAndGet();
            switch (connectionId)
            {
                case "flaky" -> {
                    if (attempt % 3 != 0)
                    {
                        throw new IllegalStateException("Connection refused (attempt " + attempt + ")");
                    }
                }
                case "slow" -> {
                    if (attempt % 2 == 0)
                    {
                        ignoreInterruptsFor(Duration.ofSeconds(20));
                    }
                }
                case "locked" -> {
                    if (!vaultOpen)
                    {
                        throw new SecuritySessionClosedException("The password of connection 'locked' is in the vault");
                    }
                }
                default -> {
                }
            }
            return databases(connectionId);
        }
        if (path.size() == 2)
        {
            return fields(path.get(1));
        }
        throw new IllegalArgumentException("Nothing to crawl at " + path);
    }

    /**
     * What a client without I/O timeouts does: core interrupts the crawl after the crawl timeout, and 5 s later the connection shows "not responding" until this returns. Don't do this in a real
     * crawler: set I/O timeouts shorter than the crawl timeout.
     */
    private static void ignoreInterruptsFor(Duration duration)
    {
        Instant until = Instant.now()
                .plus(duration);
        boolean interrupted = false;
        while (Instant.now()
                .isBefore(until))
        {
            try
            {
                Thread.sleep(Duration.between(Instant.now(), until));
            }
            catch (InterruptedException e)
            {
                interrupted = true;
            }
        }
        if (interrupted)
        {
            Thread.currentThread()
                    .interrupt();
        }
    }

    private List<MetadataNode> databases(String connectionId)
    {
        if ("big".equals(connectionId))
        {
            List<MetadataNode> collections = new ArrayList<>();
            for (int i = 1; i <= 800; i++)
            {
                collections.add(collection("events_%03d".formatted(i), i));
            }
            return List.of(new MetadataNode("telemetry", "database", Map.of(), collections, false));
        }
        long window = Instant.now()
                .getEpochSecond() / 120;
        return List.of(new MetadataNode("sales", "database", Map.of("sizeOnDisk", 52_428_800),
                List.of(collection("orders", 1200), collection("customers", 300), collection("orders_" + window, 10)), false),
                new MetadataNode("hr", "database", Map.of("sizeOnDisk", 1_048_576), List.of(collection("employees", 42), collection("departments", 7)), false),
                new MetadataNode("archive", "database", Map.of("sizeOnDisk", 0), List.of(), false));
    }

    private static MetadataNode collection(String name, int documents)
    {
        // Crawlable: the fields come from a crawl of their own, as a real crawler samples documents for them
        return new MetadataNode(name, "collection", Map.of("estimatedDocuments", documents), List.of(), true);
    }

    private static List<MetadataNode> fields(String collection)
    {
        List<MetadataNode> fields = new ArrayList<>();
        fields.add(field("_id", "objectId"));
        fields.add(field("name", "string"));
        fields.add(field("createdAt", "date"));
        if (collection.startsWith("order"))
        {
            fields.add(field("total", "decimal"));
            fields.add(new MetadataNode("customer", "field", Map.of("types", List.of("object")), List.of(field("id", "objectId"), field("email", "string")), false));
            // Keys that are data (dates here) collapse into one node, without the keys
            fields.add(MetadataNode.leaf("statusHistory", "dynamicKeys", Map.of("keyCount", 31, "valueTypes", List.of("string"))));
        }
        return fields;
    }

    private static MetadataNode field(String name, String type)
    {
        return MetadataNode.leaf(name, "field", Map.of("types", List.of(type)));
    }
}
