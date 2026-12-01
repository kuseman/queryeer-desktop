package com.queryeer.backend.api.metadata;

import java.util.List;

/**
 * Crawls a plugin's metadata one level at a time, for its {@link MetadataCache}. The plugin supplies its connections and how to crawl a level; core owns the schedule, storage, health and the vault.
 *
 * @since 0.26.0
 */
public interface MetadataCrawler
{
    /**
     * The version of the nodes this crawler returns. Raise it when their shape changes (new kinds, renamed attributes): a stored cache with another version is emptied when the cache is registered,
     * and crawled again.
     */
    int formatVersion();

    /** The connections to keep fresh. Read every tick: an id missing for 10 minutes has its cache deleted. */
    List<String> connectionIds();

    /** The connection's name in the Metadata panel. */
    default String connectionTitle(String connectionId)
    {
        return connectionId;
    }

    /**
     * What the cache's contents depend on, e.g. a hash of the endpoint and username. Read every tick, so it's cheap and never touches the vault or the network. When it differs from the stored one,
     * the connection's cache is emptied and crawled again, keeping its pause, so a changed endpoint never shows the old cluster's collections. Null, or an exception, means unknown: nothing is
     * compared or stored, and the cache is kept.
     */
    default String connectionFingerprint(String connectionId)
    {
        return null;
    }

    /**
     * Crawls one level: the root for an empty path, else the children of the crawlable node at {@code path}. Runs on a core thread whose context class loader is the plugin's, never more than once at
     * a time for the same connection and level. Stops when the thread is interrupted (the crawl timed out, or the plugin deactivates), and sets its own I/O timeouts shorter than the policy's crawl
     * timeout. Throws {@link com.queryeer.backend.api.SecuritySessionClosedException} when a secret needs the locked vault. How much to sample is the crawler's choice; core bounds the whole crawl.
     */
    List<MetadataNode> crawl(String connectionId, List<String> path) throws Exception;
}
