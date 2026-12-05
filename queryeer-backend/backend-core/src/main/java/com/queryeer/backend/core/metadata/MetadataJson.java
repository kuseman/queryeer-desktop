package com.queryeer.backend.core.metadata;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.queryeer.backend.api.metadata.MetadataChange;
import com.queryeer.backend.api.metadata.MetadataLevelStatus;
import com.queryeer.backend.api.metadata.MetadataMatch;
import com.queryeer.backend.api.metadata.MetadataNode;
import com.queryeer.backend.api.metadata.MetadataSnapshot;

/** The metadata cache's types as plain JSON values, for the {@code metadata.*} actions and the {@code metadataCache.*} protocol: times as ISO-8601 strings, states by their JSON names. */
public final class MetadataJson
{
    private MetadataJson()
    {
    }

    public static Map<String, Object> node(MetadataNode node)
    {
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("name", node.name());
        json.put("kind", node.kind());
        json.put("attributes", node.attributes());
        json.put("children", node.children()
                .stream()
                .map(MetadataJson::node)
                .toList());
        json.put("crawlable", node.crawlable());
        return json;
    }

    public static Map<String, Object> snapshot(MetadataSnapshot snapshot)
    {
        if (snapshot == null)
        {
            return null;
        }
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("nodes", snapshot.nodes()
                .stream()
                .map(MetadataJson::node)
                .toList());
        json.put("revision", snapshot.revision());
        json.put("crawledAt", time(snapshot.crawledAt()));
        json.put("status", status(snapshot.status()));
        return json;
    }

    public static Map<String, Object> status(MetadataLevelStatus status)
    {
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("connectionId", status.connectionId());
        json.put("path", status.path());
        json.put("state", status.state()
                .jsonName());
        json.put("lastCrawl", status.lastCrawl()
                .jsonName());
        json.put("lastSuccessAt", time(status.lastSuccessAt()));
        json.put("lastAttemptAt", time(status.lastAttemptAt()));
        json.put("lastFailureAt", time(status.lastFailureAt()));
        json.put("nextDueAt", time(status.nextDueAt()));
        json.put("consecutiveFailures", status.consecutiveFailures());
        json.put("usageScore", status.usageScore());
        json.put("nodeCount", status.nodeCount());
        json.put("truncated", status.truncated());
        json.put("revision", status.revision());
        json.put("lastError", status.lastError());
        return json;
    }

    public static Map<String, Object> match(MetadataMatch match)
    {
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("path", match.path());
        json.put("node", node(match.node()));
        return json;
    }

    /** A change as the frontends get it: {@code { connectionId, path, nodesChanged, revision, status }}. */
    public static Map<String, Object> change(MetadataChange change)
    {
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("connectionId", change.connectionId());
        json.put("path", change.path());
        json.put("nodesChanged", change.nodesChanged());
        json.put("revision", change.status()
                .revision());
        json.put("status", status(change.status()));
        return json;
    }

    public static List<Map<String, Object>> statuses(List<MetadataLevelStatus> statuses)
    {
        return statuses.stream()
                .map(MetadataJson::status)
                .toList();
    }

    private static String time(Instant instant)
    {
        return instant == null ? null
                : instant.toString();
    }
}
