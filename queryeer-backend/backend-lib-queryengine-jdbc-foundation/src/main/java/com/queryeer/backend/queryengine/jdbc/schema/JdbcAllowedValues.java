package com.queryeer.backend.queryengine.jdbc.schema;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * The values a column accepts, kept as attributes of its {@code column} {@link JdbcSchemaObject}. A dialect's deep schema resolver ({@link JdbcDeepSchemaResolver}) adds them when it knows them, for
 * example from a check constraint ({@code CHECK (status IN ('open', 'closed'))}) or an enum type. The editor completes them as predicate values ({@code WHERE status = |}) and lists them in the
 * column's hover.
 *
 * <pre>
 * Map&lt;String, Object&gt; attributes = new HashMap&lt;&gt;();
 * JdbcAllowedValues.put(attributes, SOURCE_CHECK_CONSTRAINT, List.of(new AllowedValue("open", "'open'", null), new AllowedValue("closed", "'closed'", null)));
 * </pre>
 *
 * @since 0.27.0
 */
public final class JdbcAllowedValues
{
    /** Attribute with a list of maps: {@code value}, optional {@code literal} and {@code description}. */
    public static final String ATTRIBUTE = "allowedValues";
    /** Attribute with where the values come from, for example {@link #SOURCE_CHECK_CONSTRAINT}. */
    public static final String SOURCE_ATTRIBUTE = "allowedValuesSource";
    /** Values from a check constraint */
    public static final String SOURCE_CHECK_CONSTRAINT = "check_constraint";
    /** Values from an enum type */
    public static final String SOURCE_ENUM = "enum";

    private JdbcAllowedValues()
    {
    }

    /**
     * A value a column accepts.
     *
     * @param value The value, for example {@code open}
     * @param literal The value as a SQL literal, for example {@code 'open'} or {@code 5}. Null to quote {@code value} as a string.
     * @param description Optional description (markdown)
     */
    public record AllowedValue(String value, String literal, String description)
    {
        public AllowedValue
        {
            Objects.requireNonNull(value, "value");
        }

        /** The SQL literal of the value. */
        public String sqlLiteral()
        {
            return literal != null ? literal
                    : "'" + value.replace("'", "''") + "'";
        }
    }

    /** Puts provided values and their source into provided column attributes. */
    public static void put(Map<String, Object> attributes, String source, List<AllowedValue> values)
    {
        List<Map<String, Object>> list = new ArrayList<>(values.size());
        for (AllowedValue value : values)
        {
            Map<String, Object> map = new LinkedHashMap<>();
            map.put("value", value.value());
            if (value.literal() != null)
            {
                map.put("literal", value.literal());
            }
            if (value.description() != null)
            {
                map.put("description", value.description());
            }
            list.add(map);
        }
        attributes.put(ATTRIBUTE, list);
        if (source != null)
        {
            attributes.put(SOURCE_ATTRIBUTE, source);
        }
    }

    /** Reads the values from provided column attributes. Empty when there are none. */
    public static List<AllowedValue> read(Map<String, Object> attributes)
    {
        if (attributes == null
                || !(attributes.get(ATTRIBUTE) instanceof List<?> list))
        {
            return List.of();
        }
        List<AllowedValue> result = new ArrayList<>(list.size());
        for (Object item : list)
        {
            if (item instanceof Map<?, ?> map
                    && map.get("value") != null)
            {
                result.add(new AllowedValue(String.valueOf(map.get("value")), map.get("literal") == null ? null
                        : String.valueOf(map.get("literal")),
                        map.get("description") == null ? null
                                : String.valueOf(map.get("description"))));
            }
        }
        return result;
    }

    /** Reads the source of the values from provided column attributes, or null. */
    public static String source(Map<String, Object> attributes)
    {
        return attributes == null ? null
                : Objects.toString(attributes.get(SOURCE_ATTRIBUTE), null);
    }
}
