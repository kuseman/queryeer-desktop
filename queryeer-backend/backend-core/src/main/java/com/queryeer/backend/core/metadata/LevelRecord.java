package com.queryeer.backend.core.metadata;

import java.time.Instant;
import java.util.List;

/** What the store keeps about one level of a connection's metadata ({@code level_state}). The level's state (crawling, paused...) is the coordinator's, not stored. */
record LevelRecord(List<String> path, double usageScore, Instant lastUsedAt, int consecutiveFailures, Instant lastAttemptAt, Instant lastSuccessAt, Instant lastFailureAt, Instant nextDueAt,
        long revision, boolean truncated, String lastError, int nodeCount)
{
    LevelRecord
    {
        path = List.copyOf(path);
    }

    static LevelRecord empty(List<String> path)
    {
        return new LevelRecord(path, 0d, null, 0, null, null, null, null, 0L, false, null, 0);
    }

    boolean root()
    {
        return path.isEmpty();
    }
}
