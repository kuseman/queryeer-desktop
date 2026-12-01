package com.queryeer.backend.api.metadata;

import static java.util.Objects.requireNonNull;

import java.util.List;

/**
 * A change of a level of a plugin's metadata cache, as {@link MetadataChangeListener} gets it: a crawl started, finished or failed, or the connection was cleared, reset, paused or resumed.
 *
 * @param connectionId the connection
 * @param path the level; the root for a change of the whole connection (a clear or a reset)
 * @param nodesChanged whether the stored nodes at and below {@code path} may have changed: a crawl that changed them, a clear, a reset. A crawl that changes a level can remove nodes, and the levels
 * below them, so a reader of a deeper path reloads too. False for a crawl that started, failed or found nothing new, and for a pause
 * @param status the level's status after the change
 * @since 0.26.0
 */
public record MetadataChange(String connectionId, List<String> path, boolean nodesChanged, MetadataLevelStatus status)
{
    public MetadataChange
    {
        requireNonNull(connectionId, "connectionId");
        path = List.copyOf(requireNonNull(path, "path"));
        requireNonNull(status, "status");
    }
}
