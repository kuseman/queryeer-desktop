package com.queryeer.backend.api.metadata;

import java.time.Instant;
import java.util.List;

/**
 * A stored level of a plugin's metadata, with its subtree up to the depth asked for.
 *
 * @param nodes the level's nodes; a node's children are filled up to the depth asked for
 * @param revision the level's revision, raised by each crawl that changed it
 * @param crawledAt when the stored nodes were crawled
 * @param status the level's status, e.g. a failed refresh above the stored nodes
 * @since 0.26.0
 */
public record MetadataSnapshot(List<MetadataNode> nodes, long revision, Instant crawledAt, MetadataLevelStatus status)
{
    public MetadataSnapshot
    {
        nodes = nodes == null ? List.of()
                : List.copyOf(nodes);
    }
}
