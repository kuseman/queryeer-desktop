package com.queryeer.backend.api.metadata;

import static java.util.Objects.requireNonNull;

import java.util.Arrays;
import java.util.List;
import java.util.Set;

/**
 * What {@link MetadataCache#find(String, MetadataQuery)} looks for: stored nodes of some kinds whose names match, at any depth under a path. Names match case-insensitively. Start from {@link #all()}
 * and narrow it with the {@code with...} methods.
 *
 * @param under the path to search under; empty for the whole connection
 * @param kinds the kinds to match; empty for any kind
 * @param name the name to match, case-insensitively; null for any name
 * @param namePrefix whether {@code name} matches names that start with it, else only names equal to it
 * @param limit the most matches returned, 1 to {@value #MAX_LIMIT}
 * @since 0.26.0
 */
public record MetadataQuery(List<String> under, Set<String> kinds, String name, boolean namePrefix, int limit)
{

    /** The most matches one query returns. */
    public static final int MAX_LIMIT = 1000;
    /** The limit of {@link #all()}. */
    public static final int DEFAULT_LIMIT = 100;

    public MetadataQuery
    {
        under = List.copyOf(requireNonNull(under, "under"));
        kinds = Set.copyOf(requireNonNull(kinds, "kinds"));
        if (limit < 1
                || limit > MAX_LIMIT)
        {
            throw new IllegalArgumentException("A metadata query's limit is between 1 and " + MAX_LIMIT + ", not " + limit);
        }
    }

    /** Every node of the connection, the first {@value #DEFAULT_LIMIT}. */
    public static MetadataQuery all()
    {
        return new MetadataQuery(List.of(), Set.of(), null, true, DEFAULT_LIMIT);
    }

    /** Only nodes below {@code path}, at any depth. */
    public MetadataQuery withUnder(List<String> path)
    {
        return new MetadataQuery(path, kinds, name, namePrefix, limit);
    }

    /** Only nodes of these kinds; none for any kind. */
    public MetadataQuery withKinds(String... matchKinds)
    {
        return new MetadataQuery(under, Set.copyOf(Arrays.asList(matchKinds)), name, namePrefix, limit);
    }

    /** Only nodes whose names start with {@code prefix}, ignoring case, e.g. for completion. */
    public MetadataQuery withNamePrefix(String prefix)
    {
        return new MetadataQuery(under, kinds, prefix, true, limit);
    }

    /** Only nodes named {@code exactName}, ignoring case, e.g. to find a table named in a query. */
    public MetadataQuery withName(String exactName)
    {
        return new MetadataQuery(under, kinds, exactName, false, limit);
    }

    public MetadataQuery withLimit(int maxMatches)
    {
        return new MetadataQuery(under, kinds, name, namePrefix, maxMatches);
    }
}
