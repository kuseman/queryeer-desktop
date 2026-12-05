package com.queryeer.backend.api.metadata;

import java.util.List;
import java.util.Optional;

/**
 * A plugin's metadata cache, which core keeps fresh in the background ({@link MetadataCacheRegistry#register(MetadataCrawler, MetadataCachePolicy)}). Safe to call from any thread, including one that
 * may be interrupted: storage runs on core's own threads.
 *
 * @since 0.26.0
 */
public interface MetadataCache
{
    /**
     * The stored level at {@code path} with its subtree up to {@code depth} (1 = only the level), or empty when it was never crawled successfully. Never crawls, and doesn't count as use.
     */
    Optional<MetadataSnapshot> snapshot(String connectionId, List<String> path, int depth);

    /**
     * Stored nodes that match {@code query}, at any depth: e.g. the tables whose names start with what was typed, or the table a query names. Shallower nodes first, then by name. Never crawls, and
     * doesn't count as use.
     */
    List<MetadataMatch> find(String connectionId, MetadataQuery query);

    /** Every level of the connection that was crawled or used, the root first; the root is listed also before its first crawl. */
    List<MetadataLevelStatus> status(String connectionId);

    /**
     * Records that the user used this level, e.g. a query ran on the collection. Throttled; the level is crawled in the background when due. Ignored when the cache knows the path isn't a level: a
     * stored node that isn't crawlable, a name the level that would list it doesn't have after a complete crawl (a typo in a query), or any level before the connection's first root crawl. So the
     * caller needn't check the name. A level below one never crawled (a table under a database not expanded yet) counts.
     */
    void recordUsage(String connectionId, List<String> path);

    /**
     * Crawls now, also on a paused or unhealthy connection. With {@code wait}, returns the new snapshot, or after a failure the stored one (empty nodes when there is none) with the failure in its
     * status; throws {@link com.queryeer.backend.api.SecuritySessionClosedException} when the crawl needs the locked vault. Without {@code wait}, returns empty at once.
     */
    Optional<MetadataSnapshot> refresh(String connectionId, List<String> path, boolean wait);

    /** Forgets a connection's cache; the next tick crawls it again. Rarely needed: see {@link MetadataCrawler#connectionFingerprint(String)}. */
    void invalidate(String connectionId);

    /** Hears about every change of this cache from now on, until {@link #removeListener(MetadataChangeListener)} or the plugin deactivates. */
    void addListener(MetadataChangeListener listener);

    void removeListener(MetadataChangeListener listener);
}
