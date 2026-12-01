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
     * The stored level at {@code path} with its subtree up to {@code depth} (1 = only the level), or empty when it was never crawled. Never crawls, and doesn't count as use.
     */
    Optional<MetadataSnapshot> snapshot(String connectionId, List<String> path, int depth);

    /** Records that the user used this level, e.g. a query ran on the collection. Throttled; the level is crawled in the background when due. */
    void recordUsage(String connectionId, List<String> path);

    /** Crawls now, also on a paused connection. With {@code wait}, returns the new snapshot (or the stored one with the failure); without, returns empty at once. */
    Optional<MetadataSnapshot> refresh(String connectionId, List<String> path, boolean wait);

    /** Forgets a connection's cache; the next tick crawls it again. Rarely needed: see {@link MetadataCrawler#connectionFingerprint(String)}. */
    void invalidate(String connectionId);
}
