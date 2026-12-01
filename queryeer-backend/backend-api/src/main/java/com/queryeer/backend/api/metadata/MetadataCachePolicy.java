package com.queryeer.backend.api.metadata;

import static java.util.Objects.requireNonNull;

import java.time.Duration;
import java.util.Comparator;
import java.util.List;

/**
 * How a plugin's metadata cache is refreshed and bounded. Start from {@link #defaults()} and change what the source needs with the {@code with...} methods.
 *
 * @param rootInterval how often each connection's root level is crawled
 * @param levelIntervals the interval of a level below the root by its usage score, the highest matching {@link UsageTier#minScore()} first; a level under every tier gets the lowest tier's interval
 * @param crawlTimeout the longest one crawl of one level may run; it is then interrupted and counted as a failure
 * @param maxNodesPerCrawl the most nodes kept from one crawl, counted over the returned subtree, breadth first
 * @param maxParallelCrawls background crawls of this plugin running at once; a crawl the user asked for (an expand, a refresh) gets a slot of its own on top, so it never waits behind them
 * @since 0.26.0
 */
public record MetadataCachePolicy(Duration rootInterval, List<UsageTier> levelIntervals, Duration crawlTimeout, int maxNodesPerCrawl, int maxParallelCrawls)
{
    /** A level's interval when its usage score is at least {@code minScore}. */
    public record UsageTier(double minScore, Duration interval)
    {
        public UsageTier
        {
            requireNonNull(interval, "interval");
            if (!(minScore >= 0d
                    && minScore <= 1d))
            {
                throw new IllegalArgumentException("A usage tier's minimum score is between 0 and 1, not " + minScore);
            }
            if (interval.isNegative()
                    || interval.isZero())
            {
                throw new IllegalArgumentException("A usage tier's interval must be positive");
            }
        }
    }

    public MetadataCachePolicy
    {
        requireNonNull(rootInterval, "rootInterval");
        requireNonNull(levelIntervals, "levelIntervals");
        requireNonNull(crawlTimeout, "crawlTimeout");
        if (rootInterval.isNegative()
                || rootInterval.isZero()
                || crawlTimeout.isNegative()
                || crawlTimeout.isZero())
        {
            throw new IllegalArgumentException("The root interval and the crawl timeout must be positive");
        }
        if (levelIntervals.isEmpty())
        {
            throw new IllegalArgumentException("A policy needs at least one usage tier");
        }
        if (maxNodesPerCrawl < 1
                || maxParallelCrawls < 1)
        {
            throw new IllegalArgumentException("maxNodesPerCrawl and maxParallelCrawls must be at least 1");
        }
        levelIntervals = levelIntervals.stream()
                .sorted(Comparator.comparingDouble(UsageTier::minScore)
                        .reversed())
                .toList();
    }

    /** Root every 2 minutes; levels by usage every 5 minutes, hour, 6 hours or day; 60 s per crawl, 20,000 nodes, 2 crawls at once. */
    public static MetadataCachePolicy defaults()
    {
        return new MetadataCachePolicy(Duration.ofMinutes(2),
                List.of(new UsageTier(0.8d, Duration.ofMinutes(5)), new UsageTier(0.5d, Duration.ofHours(1)), new UsageTier(0.2d, Duration.ofHours(6)), new UsageTier(0d, Duration.ofDays(1))),
                Duration.ofSeconds(60), 20_000, 2);
    }

    public MetadataCachePolicy withRootInterval(Duration interval)
    {
        return new MetadataCachePolicy(interval, levelIntervals, crawlTimeout, maxNodesPerCrawl, maxParallelCrawls);
    }

    public MetadataCachePolicy withLevelIntervals(List<UsageTier> tiers)
    {
        return new MetadataCachePolicy(rootInterval, tiers, crawlTimeout, maxNodesPerCrawl, maxParallelCrawls);
    }

    public MetadataCachePolicy withCrawlTimeout(Duration timeout)
    {
        return new MetadataCachePolicy(rootInterval, levelIntervals, timeout, maxNodesPerCrawl, maxParallelCrawls);
    }

    public MetadataCachePolicy withMaxNodesPerCrawl(int maxNodes)
    {
        return new MetadataCachePolicy(rootInterval, levelIntervals, crawlTimeout, maxNodes, maxParallelCrawls);
    }

    public MetadataCachePolicy withMaxParallelCrawls(int maxCrawls)
    {
        return new MetadataCachePolicy(rootInterval, levelIntervals, crawlTimeout, maxNodesPerCrawl, maxCrawls);
    }
}
