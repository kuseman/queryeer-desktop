package com.queryeer.backend.testkit;

import static com.queryeer.backend.api.PayloadUtils.isBlank;

import java.util.List;

import com.queryeer.backend.api.PayloadMapper;

import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.type.CollectionType;

/**
 * A {@link PayloadMapper} that maps like Queryeer's: Jackson, ignoring unknown properties and nulls for primitives. For tests of a plugin's handlers and settings, where Queryeer would pass its own
 * mapper. Since 0.28.
 */
public record TestPayloadMapper() implements PayloadMapper
{
    /** The Jackson mapper, configured as Queryeer's, e.g. to read a JSON fixture into a map. */
    //@formatter:off
    public static final JsonMapper JSON_MAPPER = JsonMapper.builder()
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
            .disable(DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES)
            .build();
    //@formatter:on

    @Override
    public <T> T convert(Object fromValue, Class<T> toValueType)
    {
        try
        {
            return JSON_MAPPER.convertValue(fromValue, toValueType);
        }
        catch (JacksonException e)
        {
            throw new IllegalArgumentException("Could not convert value to " + toValueType.getSimpleName() + ": " + e.getMessage(), e);
        }
    }

    @Override
    public <T> List<T> convertToList(Object fromValue, Class<T> toValueType)
    {
        if (fromValue == null)
        {
            return List.of();
        }
        @SuppressWarnings("unchecked")
        List<Object> list = fromValue instanceof List lst ? lst
                : List.of(fromValue);
        CollectionType type = JSON_MAPPER.getTypeFactory()
                .constructCollectionType(List.class, toValueType);
        try
        {
            return JSON_MAPPER.convertValue(list, type);
        }
        catch (JacksonException e)
        {
            throw new IllegalArgumentException("Could not convert list to " + toValueType.getSimpleName() + ": " + e.getMessage(), e);
        }
    }

    @Override
    public <T> T parseJson(String json, Class<T> toValueType)
    {
        if (isBlank(json))
        {
            return null;
        }

        try
        {
            return JSON_MAPPER.readValue(json, toValueType);
        }
        catch (JacksonException e)
        {
            throw new RuntimeException("Error reading JSON value: " + json, e);
        }
    }

    @Override
    public String writeJson(Object value)
    {
        try
        {
            return JSON_MAPPER.writeValueAsString(value);
        }
        catch (JacksonException e)
        {
            throw new RuntimeException("Error writing JSON from: " + value, e);
        }
    }
}
