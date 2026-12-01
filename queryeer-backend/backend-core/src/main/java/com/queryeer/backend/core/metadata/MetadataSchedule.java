package com.queryeer.backend.core.metadata;

import java.time.Duration;
import java.time.Instant;

import com.queryeer.backend.api.metadata.MetadataCachePolicy;
import com.queryeer.backend.api.metadata.MetadataCachePolicy.UsageTier;

/**
 * When a level of a metadata cache is crawled next, and how its usage score moves. Taken from the JDBC engine's schema cache (JdbcSchemaCrawlPolicy, JdbcSchemaStore, JdbcSchemaCrawlCoordinator):
 * usage adds 0.3 and decays with a half-life of 7 days; a level's interval comes from its score's tier; failures back off ×2…×16, at most 7 days, the root's too; intervals get ±10% jitter that is the
 * same for a connection each time, so connections don't all crawl at once.
 */
final class MetadataSchedule
{
    static final double USAGE_INCREMENT = 0.3d;
    static final Duration USAGE_HALF_LIFE = Duration.ofDays(7);
    static final Duration MAX_INTERVAL = Duration.ofDays(7);
    private static final long MIN_INTERVAL_MS = 500L;

    private MetadataSchedule()
    {
    }

    /** The usage score after one more use at {@code now}, decayed from {@code lastUsedAt}. */
    static double addUsage(double score, Instant lastUsedAt, Instant now)
    {
        return Math.min(1d, decay(score, lastUsedAt, now) + USAGE_INCREMENT);
    }

    /** The score decayed from {@code lastUsedAt} to {@code now}; unchanged without a last use. */
    static double decay(double score, Instant lastUsedAt, Instant now)
    {
        if (lastUsedAt == null)
        {
            return score;
        }
        double elapsedMs = Math.max(0d, now.toEpochMilli() - lastUsedAt.toEpochMilli());
        return score * Math.pow(0.5d, elapsedMs / USAGE_HALF_LIFE.toMillis());
    }

    /** The interval until a level's next crawl, before jitter: the root's or its usage tier's, backed off by its failures. */
    static Duration interval(MetadataCachePolicy policy, boolean root, double usageScore, int consecutiveFailures)
    {
        Duration base = root ? policy.rootInterval()
                : tierInterval(policy, usageScore);
        long multiplier = consecutiveFailures <= 0 ? 1L
                : Math.min(16L, 1L << Math.min(4, consecutiveFailures));
        long millis = Math.min(MAX_INTERVAL.toMillis(), saturatedMultiply(base.toMillis(), multiplier));
        return Duration.ofMillis(millis);
    }

    /** When the level is due next: {@code from} plus its interval with the connection's jitter. */
    static Instant nextDue(MetadataCachePolicy policy, String connectionId, boolean root, double usageScore, int consecutiveFailures, Instant from)
    {
        return from.plusMillis(jitter(interval(policy, root, usageScore, consecutiveFailures).toMillis(), connectionId));
    }

    /** ±10% of the interval, the same for a connection each time; at least half a second. */
    static long jitter(long intervalMs, String connectionId)
    {
        long magnitude = Math.max(1L, intervalMs / 10L);
        long hash = Math.abs((long) connectionId.hashCode());
        long offset = (hash % (2L * magnitude + 1L)) - magnitude;
        return Math.max(MIN_INTERVAL_MS, intervalMs + offset);
    }

    private static Duration tierInterval(MetadataCachePolicy policy, double usageScore)
    {
        // The tiers are sorted by score, highest first
        for (UsageTier tier : policy.levelIntervals())
        {
            if (usageScore >= tier.minScore())
            {
                return tier.interval();
            }
        }
        return policy.levelIntervals()
                .get(policy.levelIntervals()
                        .size() - 1)
                .interval();
    }

    private static long saturatedMultiply(long value, long multiplier)
    {
        long result = value * multiplier;
        return value != 0
                && result / value != multiplier ? Long.MAX_VALUE
                        : result;
    }
}
