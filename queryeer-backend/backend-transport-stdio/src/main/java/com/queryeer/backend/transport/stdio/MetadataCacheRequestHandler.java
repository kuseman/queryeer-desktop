package com.queryeer.backend.transport.stdio;

import static java.util.Objects.requireNonNull;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

import com.queryeer.backend.contract.BackendEnvelope;
import com.queryeer.backend.contract.BackendError;
import com.queryeer.backend.contract.BackendErrorCode;
import com.queryeer.backend.contract.EnvelopeType;
import com.queryeer.backend.contract.ProtocolVersion;
import com.queryeer.backend.core.metadata.MetadataCacheService;

/**
 * The Metadata panel's methods: {@code metadataCache.list}, {@code metadataCache.refresh}, {@code metadataCache.clear} and {@code metadataCache.setPaused} (METADATA_CACHE_SPEC.md, The Metadata
 * panel). Core's own, over every plugin's cache, not a plugin's actions.
 */
final class MetadataCacheRequestHandler implements RequestHandler
{
    static final String LIST = "metadataCache.list";
    static final String REFRESH = "metadataCache.refresh";
    static final String CLEAR = "metadataCache.clear";
    static final String SET_PAUSED = "metadataCache.setPaused";
    static final String CHANGED = "metadataCache.changed";

    private final String method;
    private final ResponseWriter responseWriter;
    private final MetadataCacheService metadataCaches;
    private final Function<String, String> pluginTitles;

    MetadataCacheRequestHandler(String method, ResponseWriter responseWriter, MetadataCacheService metadataCaches, Function<String, String> pluginTitles)
    {
        this.method = requireNonNull(method, "method");
        this.responseWriter = requireNonNull(responseWriter, "responseWriter");
        this.metadataCaches = requireNonNull(metadataCaches, "metadataCaches");
        this.pluginTitles = requireNonNull(pluginTitles, "pluginTitles");
    }

    /** The handlers of all four methods. */
    static List<RequestHandler> all(ResponseWriter responseWriter, MetadataCacheService metadataCaches, Function<String, String> pluginTitles)
    {
        return List.of(new MetadataCacheRequestHandler(LIST, responseWriter, metadataCaches, pluginTitles), new MetadataCacheRequestHandler(REFRESH, responseWriter, metadataCaches, pluginTitles),
                new MetadataCacheRequestHandler(CLEAR, responseWriter, metadataCaches, pluginTitles), new MetadataCacheRequestHandler(SET_PAUSED, responseWriter, metadataCaches, pluginTitles));
    }

    @Override
    public String method()
    {
        return method;
    }

    @Override
    public void handle(BackendEnvelope envelope)
    {
        Map<?, ?> params = envelope.params() instanceof Map<?, ?> map ? map
                : Map.of();
        Object result;
        try
        {
            result = switch (method)
            {
                case LIST -> metadataCaches.list(optionalString(params, "pluginId"), optionalString(params, "connectionId"), pluginTitles);
                case REFRESH -> {
                    metadataCaches.refresh(requiredString(params, "pluginId"), requiredString(params, "connectionId"), path(params));
                    yield null;
                }
                case CLEAR -> {
                    metadataCaches.clear(requiredString(params, "pluginId"), requiredString(params, "connectionId"));
                    yield null;
                }
                case SET_PAUSED -> {
                    if (!(params.get("paused") instanceof Boolean paused))
                    {
                        throw new IllegalArgumentException("'paused' must be true or false");
                    }
                    metadataCaches.setPaused(requiredString(params, "pluginId"), requiredString(params, "connectionId"), paused);
                    yield null;
                }
                default -> throw new IllegalStateException("Unknown method " + method);
            };
        }
        catch (IllegalArgumentException e)
        {
            respondError(envelope, BackendErrorCode.VALIDATION, e.getMessage());
            return;
        }
        catch (RuntimeException e)
        {
            respondError(envelope, BackendErrorCode.INTERNAL, String.valueOf(e.getMessage()));
            return;
        }
        responseWriter.write(new BackendEnvelope(ProtocolVersion.V1_0_0, EnvelopeType.RESPONSE, envelope.id(), null, null, null, result, null));
    }

    private void respondError(BackendEnvelope envelope, BackendErrorCode code, String message)
    {
        responseWriter.write(new BackendEnvelope(ProtocolVersion.V1_0_0, EnvelopeType.RESPONSE, envelope.id(), null, null, null, null, new BackendError(code, message, Map.of("method", method))));
    }

    private static String optionalString(Map<?, ?> params, String key)
    {
        Object value = params.get(key);
        if (value == null)
        {
            return null;
        }
        if (value instanceof String text)
        {
            return text;
        }
        throw new IllegalArgumentException("'" + key + "' must be a string");
    }

    private static String requiredString(Map<?, ?> params, String key)
    {
        String value = optionalString(params, key);
        if (value == null
                || value.isBlank())
        {
            throw new IllegalArgumentException("'" + key + "' is required");
        }
        return value;
    }

    /** The level's path, or null for the whole connection. */
    private static List<String> path(Map<?, ?> params)
    {
        Object value = params.get("path");
        if (value == null)
        {
            return null;
        }
        if (!(value instanceof List<?> list))
        {
            throw new IllegalArgumentException("'path' must be a list of strings");
        }
        List<String> path = new ArrayList<>(list.size());
        for (Object item : list)
        {
            if (!(item instanceof String text))
            {
                throw new IllegalArgumentException("'path' must be a list of strings");
            }
            path.add(text);
        }
        return path;
    }
}
