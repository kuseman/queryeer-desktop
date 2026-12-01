package com.queryeer.backend.api.metadata;

import static java.util.Objects.requireNonNull;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * A node of a plugin's metadata: a database, collection, index, topic, field... Structure only, never data: names, kinds, types, counts and sizes. Document values, distinct values, sample messages
 * and anything taken from a field's contents stay out of it, because the cache is written to disk unencrypted. Field names can be data too (documents keyed by user id or date): collapse such an
 * object into one node of kind {@code dynamicKeys} with the key count and the value types, without the keys. Values that change all the time (a busy table's row count, a topic's offsets, consumer
 * lag) make every crawl a change: fetch them live instead.
 *
 * @param name unique among its siblings, case-sensitive; any characters, including {@code .} and {@code /}
 * @param kind the plugin's own vocabulary ({@code database}, {@code collection}, {@code index}, {@code topic}, {@code field}...); core never interprets it
 * @param attributes plain JSON values: strings, numbers, booleans, lists and maps of them, stored as JSON. Anything else (a driver's own type, an object) is written as JSON would write it and read
 * back as maps; numbers read back as the smallest fitting type (a {@code long} 10 as an {@code Integer}), so read them as {@link Number}
 * @param children the node's children returned by the same crawl; empty for a crawlable node, whose children come from its own crawl
 * @param crawlable whether the node's children come from a crawl of their own, e.g. a collection's sampled fields
 * @since 0.26.0
 */
public record MetadataNode(String name, String kind, Map<String, Object> attributes, List<MetadataNode> children, boolean crawlable)
{
    public MetadataNode
    {
        requireNonNull(name, "name");
        requireNonNull(kind, "kind");
        attributes = attributes == null ? Map.of()
                : Collections.unmodifiableMap(new LinkedHashMap<>(attributes));
        children = children == null ? List.of()
                : List.copyOf(children);
    }

    /** A node without children that isn't crawlable, e.g. a topic or a field. */
    public static MetadataNode leaf(String name, String kind, Map<String, Object> attributes)
    {
        return new MetadataNode(name, kind, attributes, List.of(), false);
    }
}
