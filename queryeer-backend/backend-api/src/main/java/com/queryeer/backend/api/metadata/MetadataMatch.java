package com.queryeer.backend.api.metadata;

import static java.util.Objects.requireNonNull;

import java.util.List;

/**
 * A node found by {@link MetadataCache#find(String, MetadataQuery)}.
 *
 * @param path the node's path from the root, its own name last
 * @param node the node, without its children
 * @since 0.26.0
 */
public record MetadataMatch(List<String> path, MetadataNode node)
{
    public MetadataMatch
    {
        path = List.copyOf(requireNonNull(path, "path"));
        requireNonNull(node, "node");
    }
}
