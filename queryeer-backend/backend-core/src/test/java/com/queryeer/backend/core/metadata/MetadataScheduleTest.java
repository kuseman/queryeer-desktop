package com.queryeer.backend.core.metadata;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.time.Instant;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.queryeer.backend.api.metadata.MetadataCachePolicy;
import com.queryeer.backend.api.metadata.MetadataCachePolicy.UsageTier;

class MetadataScheduleTest
{
    private final MetadataCachePolicy policy = MetadataCachePolicy.defaults();

    @Test
    void picks_the_roots_interval_and_a_levels_by_its_usage_tier()
    {
        assertEquals(Duration.ofMinutes(2), MetadataSchedule.interval(policy, true, 0d, 0));
        assertEquals(Duration.ofMinutes(5), MetadataSchedule.interval(policy, false, 0.9d, 0));
        assertEquals(Duration.ofHours(1), MetadataSchedule.interval(policy, false, 0.5d, 0));
        assertEquals(Duration.ofHours(6), MetadataSchedule.interval(policy, false, 0.2d, 0));
        assertEquals(Duration.ofDays(1), MetadataSchedule.interval(policy, false, 0d, 0));
    }

    @Test
    void backs_off_failures_up_to_sixteen_times_and_seven_days_also_for_the_root()
    {
        assertEquals(Duration.ofMinutes(4), MetadataSchedule.interval(policy, true, 0d, 1));
        assertEquals(Duration.ofMinutes(32), MetadataSchedule.interval(policy, true, 0d, 4));
        assertEquals(Duration.ofMinutes(32), MetadataSchedule.interval(policy, true, 0d, 40));
        assertEquals(Duration.ofDays(7), MetadataSchedule.interval(policy, false, 0d, 4));
    }

    @Test
    void adds_usage_and_halves_it_every_seven_days()
    {
        Instant t0 = Instant.parse("2026-12-01T10:00:00Z");
        assertEquals(0.3d, MetadataSchedule.addUsage(0d, null, t0), 1e-9);
        assertEquals(1d, MetadataSchedule.addUsage(0.9d, t0, t0), 1e-9);
        assertEquals(0.4d, MetadataSchedule.decay(0.8d, t0, t0.plus(Duration.ofDays(7))), 1e-9);
        assertEquals(0.5d, MetadataSchedule.addUsage(0.4d, t0, t0.plus(Duration.ofDays(7))), 1e-9);
    }

    @Test
    void jitters_by_at_most_ten_percent_the_same_way_for_a_connection()
    {
        long interval = Duration.ofMinutes(10)
                .toMillis();
        for (String connection : List.of("a", "prod-cluster", "örebro", ""))
        {
            long jittered = MetadataSchedule.jitter(interval, connection);
            assertTrue(Math.abs(jittered - interval) <= interval / 10, connection + ": " + jittered);
            assertEquals(jittered, MetadataSchedule.jitter(interval, connection));
        }
        assertEquals(500L, MetadataSchedule.jitter(10L, "a"));
    }

    @Test
    void a_policy_sorts_its_tiers_and_refuses_impossible_values()
    {
        MetadataCachePolicy custom = policy.withLevelIntervals(List.of(new UsageTier(0d, Duration.ofHours(2)), new UsageTier(0.7d, Duration.ofMinutes(1))));
        assertEquals(0.7d, custom.levelIntervals()
                .get(0)
                .minScore());
        assertEquals(Duration.ofMinutes(1), MetadataSchedule.interval(custom, false, 0.8d, 0));
        assertThrows(IllegalArgumentException.class, () -> policy.withMaxParallelCrawls(0));
        assertThrows(IllegalArgumentException.class, () -> policy.withCrawlTimeout(Duration.ZERO));
        assertThrows(IllegalArgumentException.class, () -> policy.withLevelIntervals(List.of()));
    }
}
