package com.queryeer.backend.api.metadata;

import java.time.Instant;
import java.util.List;

/**
 * One level of a plugin's metadata cache: when it was crawled and will be, how it went, and how much it holds.
 *
 * @param connectionId the connection
 * @param path the level: empty for the root, else the crawlable node's path
 * @param state where it stands, the connection's state (paused, an unhealthy root) outranking the level's own
 * @param lastCrawl how the level's own last crawl went, whatever the state: whether it failed, read here rather than from the state
 * @param lastSuccessAt the last successful crawl, null when never
 * @param lastAttemptAt the last crawl, successful or not, null when never
 * @param lastFailureAt the last failed crawl, null when never or when it succeeded since
 * @param nextDueAt when it is crawled next in the background, null when it isn't scheduled
 * @param consecutiveFailures failures since the last success
 * @param usageScore how much it is used, 0 to 1, decaying with a half-life of 7 days
 * @param nodeCount the nodes stored for it
 * @param truncated whether the last crawl returned more than the policy's node limit, so only the first were kept
 * @param revision raised by each crawl that changed what is stored
 * @param lastError the last failure's message, null when it succeeded since
 * @since 0.26.0
 */
public record MetadataLevelStatus(String connectionId, List<String> path, MetadataLevelState state, MetadataCrawlOutcome lastCrawl, Instant lastSuccessAt, Instant lastAttemptAt, Instant lastFailureAt,
        Instant nextDueAt, int consecutiveFailures, double usageScore, int nodeCount, boolean truncated, long revision, String lastError)
{
    public MetadataLevelStatus
    {
        path = path == null ? List.of()
                : List.copyOf(path);
        lastCrawl = lastCrawl == null ? MetadataCrawlOutcome.NONE
                : lastCrawl;
    }
}
