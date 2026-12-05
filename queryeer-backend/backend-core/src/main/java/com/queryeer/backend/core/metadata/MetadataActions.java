package com.queryeer.backend.core.metadata;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import com.queryeer.backend.api.PluginActionRegistry;
import com.queryeer.backend.api.metadata.MetadataLevelStatus;
import com.queryeer.backend.api.metadata.MetadataQuery;
import com.queryeer.backend.api.metadata.MetadataSnapshot;

/**
 * The {@code metadata.*} actions core registers for a plugin with a metadata cache, which its frontend calls with {@code context.backend.invoke} (METADATA_CACHE_SPEC.md, Frontend actions). A bad
 * payload is an {@link IllegalArgumentException}, reported to the frontend as a validation error.
 */
final class MetadataActions
{
    static final String SNAPSHOT = "metadata.snapshot";
    static final String REFRESH = "metadata.refresh";
    static final String USAGE = "metadata.usage";
    static final String STATUS = "metadata.status";
    static final String FIND = "metadata.find";

    private MetadataActions()
    {
    }

    static void register(PluginMetadataCache cache, PluginActionRegistry actions)
    {
        actions.register(SNAPSHOT, payload -> snapshot(cache, map(payload)));
        actions.register(REFRESH, payload -> refresh(cache, map(payload)));
        actions.register(USAGE, payload ->
        {
            Map<String, Object> request = map(payload);
            cache.recordUsage(connectionId(request), path(request, "path"));
            return null;
        });
        actions.register(STATUS, payload -> status(cache, map(payload)));
        actions.register(FIND, payload -> find(cache, map(payload)));
    }

    /** {@code { connectionId, path?, depth?, crawlIfMissing? }}: a level never crawled is crawled first with {@code crawlIfMissing}, and gets a usage score unless the cache knows it isn't a level. */
    private static Object snapshot(PluginMetadataCache cache, Map<String, Object> request)
    {
        String connectionId = connectionId(request);
        List<String> path = path(request, "path");
        int depth = integer(request, "depth", 1);
        Optional<MetadataSnapshot> snapshot = cache.snapshot(connectionId, path, depth);
        if (snapshot.isPresent()
                || !bool(request, "crawlIfMissing", false))
        {
            return MetadataJson.snapshot(snapshot.orElse(null));
        }
        cache.recordUsage(connectionId, path);
        MetadataSnapshot crawled = cache.refresh(connectionId, path, true)
                .orElse(null);
        // Read again for the depth asked for; a failed first crawl answers with its status and no nodes
        return MetadataJson.snapshot(cache.snapshot(connectionId, path, depth)
                .orElse(crawled));
    }

    /** {@code { connectionId, path?, wait? }}. */
    private static Object refresh(PluginMetadataCache cache, Map<String, Object> request)
    {
        Optional<MetadataSnapshot> snapshot = cache.refresh(connectionId(request), path(request, "path"), bool(request, "wait", false));
        return MetadataJson.snapshot(snapshot.orElse(null));
    }

    /** {@code { connectionId? }}: the levels of one connection, or of every connection the crawler lists. */
    private static Object status(PluginMetadataCache cache, Map<String, Object> request)
    {
        Object connectionId = request.get("connectionId");
        if (connectionId != null)
        {
            return MetadataJson.statuses(cache.status(string(connectionId, "connectionId")));
        }
        List<MetadataLevelStatus> statuses = new ArrayList<>();
        for (String id : cache.connectionIds())
        {
            statuses.addAll(cache.status(id));
        }
        return MetadataJson.statuses(statuses);
    }

    /** {@code { connectionId, under?, kinds?, name?, prefix?, limit? }}: {@code prefix} defaults to true. */
    private static Object find(PluginMetadataCache cache, Map<String, Object> request)
    {
        MetadataQuery query = MetadataQuery.all()
                .withUnder(path(request, "under"))
                .withKinds(strings(request, "kinds").toArray(String[]::new))
                .withLimit(Math.clamp(integer(request, "limit", MetadataQuery.DEFAULT_LIMIT), 1, MetadataQuery.MAX_LIMIT));
        Object name = request.get("name");
        if (name != null)
        {
            String value = string(name, "name");
            query = bool(request, "prefix", true) ? query.withNamePrefix(value)
                    : query.withName(value);
        }
        return cache.find(connectionId(request), query)
                .stream()
                .map(MetadataJson::match)
                .toList();
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(Object payload)
    {
        if (payload instanceof Map<?, ?> map)
        {
            return (Map<String, Object>) map;
        }
        throw new IllegalArgumentException("A metadata action needs an object payload");
    }

    private static String connectionId(Map<String, Object> request)
    {
        Object value = request.get("connectionId");
        if (value == null)
        {
            throw new IllegalArgumentException("A metadata action needs a connectionId");
        }
        String connectionId = string(value, "connectionId");
        if (connectionId.isBlank())
        {
            throw new IllegalArgumentException("A metadata action needs a connectionId");
        }
        return connectionId;
    }

    private static List<String> path(Map<String, Object> request, String key)
    {
        return strings(request, key);
    }

    private static List<String> strings(Map<String, Object> request, String key)
    {
        Object value = request.get(key);
        if (value == null)
        {
            return List.of();
        }
        if (!(value instanceof List<?> list))
        {
            throw new IllegalArgumentException("'" + key + "' must be a list of strings");
        }
        List<String> strings = new ArrayList<>(list.size());
        for (Object item : list)
        {
            if (!(item instanceof String text))
            {
                throw new IllegalArgumentException("'" + key + "' must be a list of strings");
            }
            strings.add(text);
        }
        return strings;
    }

    private static String string(Object value, String key)
    {
        if (value instanceof String text)
        {
            return text;
        }
        throw new IllegalArgumentException("'" + key + "' must be a string");
    }

    private static int integer(Map<String, Object> request, String key, int defaultValue)
    {
        Object value = request.get(key);
        if (value == null)
        {
            return defaultValue;
        }
        if (value instanceof Number number
                && number.doubleValue() == Math.rint(number.doubleValue()))
        {
            return number.intValue();
        }
        throw new IllegalArgumentException("'" + key + "' must be a whole number");
    }

    private static boolean bool(Map<String, Object> request, String key, boolean defaultValue)
    {
        Object value = request.get(key);
        if (value == null)
        {
            return defaultValue;
        }
        if (value instanceof Boolean flag)
        {
            return flag;
        }
        throw new IllegalArgumentException("'" + key + "' must be true or false");
    }
}
