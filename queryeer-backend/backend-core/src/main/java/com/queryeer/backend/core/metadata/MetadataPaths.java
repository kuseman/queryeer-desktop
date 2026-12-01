package com.queryeer.backend.core.metadata;

import java.util.ArrayList;
import java.util.List;

import com.queryeer.backend.core.MapperUtils;

import tools.jackson.core.type.TypeReference;

/**
 * Paths of a metadata cache's levels and nodes, and their keys in the store: the path as a JSON array, e.g. {@code ["sales","orders"]}, and {@code []} for the root. Exact and case-sensitive, so names
 * with {@code .} or {@code /} need no escaping.
 */
final class MetadataPaths
{
    static final String ROOT_KEY = "[]";
    private static final TypeReference<List<String>> PATH_TYPE = new TypeReference<>()
    {
    };

    private MetadataPaths()
    {
    }

    static String key(List<String> path)
    {
        if (path == null
                || path.isEmpty())
        {
            return ROOT_KEY;
        }
        for (String name : path)
        {
            if (name == null)
            {
                throw new IllegalArgumentException("A metadata path has no null names: " + path);
            }
        }
        return MapperUtils.MAPPER.writeValueAsString(path);
    }

    static List<String> path(String key)
    {
        if (key == null
                || ROOT_KEY.equals(key))
        {
            return List.of();
        }
        return List.copyOf(MapperUtils.MAPPER.readValue(key, PATH_TYPE));
    }

    static List<String> child(List<String> path, String name)
    {
        List<String> child = new ArrayList<>(path.size() + 1);
        child.addAll(path);
        child.add(name);
        return List.copyOf(child);
    }

    /** What every descendant's key starts with: {@code ["sales","orders",} for {@code ["sales","orders"]}, {@code [} for the root. */
    static String descendantPrefix(String key)
    {
        if (ROOT_KEY.equals(key))
        {
            return "[";
        }
        return key.substring(0, key.length() - 1) + ",";
    }
}
