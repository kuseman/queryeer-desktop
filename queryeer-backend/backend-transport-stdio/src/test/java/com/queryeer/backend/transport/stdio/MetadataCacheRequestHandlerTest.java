package com.queryeer.backend.transport.stdio;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.queryeer.backend.api.LoggerService;
import com.queryeer.backend.api.metadata.MetadataCachePolicy;
import com.queryeer.backend.api.metadata.MetadataCrawler;
import com.queryeer.backend.api.metadata.MetadataNode;
import com.queryeer.backend.contract.BackendEnvelope;
import com.queryeer.backend.contract.EnvelopeType;
import com.queryeer.backend.contract.ProtocolVersion;
import com.queryeer.backend.core.MapperUtils;
import com.queryeer.backend.core.PluginActionService;
import com.queryeer.backend.core.metadata.MetadataCacheService;

class MetadataCacheRequestHandlerTest
{
    @TempDir
    Path directory;

    private MetadataCacheService metadataCaches;

    @BeforeEach
    void start()
    {
        metadataCaches = new MetadataCacheService(directory, null, new LoggerService()
        {
            @Override
            public void info(String message)
            {
            }

            @Override
            public void warn(String message)
            {
            }

            @Override
            public void error(String message, Throwable error)
            {
            }
        });
        metadataCaches.forPlugin("com.example.mongodb", null, new PluginActionService().forCore("com.example.mongodb"))
                .register(new MetadataCrawler()
                {
                    @Override
                    public int formatVersion()
                    {
                        return 1;
                    }

                    @Override
                    public List<String> connectionIds()
                    {
                        return List.of("local");
                    }

                    @Override
                    public String connectionTitle(String connectionId)
                    {
                        return "Local MongoDB";
                    }

                    @Override
                    public List<MetadataNode> crawl(String connectionId, List<String> path)
                    {
                        return List.of(MetadataNode.leaf("sales", "database", Map.of()));
                    }
                }, MetadataCachePolicy.defaults());
    }

    @AfterEach
    void close()
    {
        metadataCaches.close();
    }

    @Test
    void listsEveryPluginsConnectionsWithTheirLevels() throws Exception
    {
        BackendEnvelope response = handle(MetadataCacheRequestHandler.LIST, Map.of());

        Assertions.assertNull(response.error());
        List<?> entries = (List<?>) response.result();
        Assertions.assertEquals(1, entries.size());
        Map<?, ?> entry = (Map<?, ?>) entries.get(0);
        Assertions.assertEquals("com.example.mongodb", entry.get("pluginId"));
        Assertions.assertEquals("MongoDB", entry.get("pluginTitle"));
        Assertions.assertEquals(true, entry.get("active"));
        Assertions.assertEquals("Local MongoDB", entry.get("connectionTitle"));
        Map<?, ?> root = (Map<?, ?>) ((List<?>) entry.get("levels")).get(0);
        Assertions.assertEquals(List.of(), root.get("path"));
        Assertions.assertEquals("due", root.get("state"));
    }

    @Test
    void refreshesPausesAndClearsAConnection() throws Exception
    {
        Assertions.assertNull(handle(MetadataCacheRequestHandler.SET_PAUSED, Map.of("pluginId", "com.example.mongodb", "connectionId", "local", "paused", true)).error());
        Assertions.assertNull(handle(MetadataCacheRequestHandler.REFRESH, Map.of("pluginId", "com.example.mongodb", "connectionId", "local", "path", List.of())).error());
        Map<?, ?> entry = (Map<?, ?>) ((List<?>) handle(MetadataCacheRequestHandler.LIST, Map.of("connectionId", "local")).result()).get(0);
        Assertions.assertEquals(true, entry.get("paused"));

        Assertions.assertNull(handle(MetadataCacheRequestHandler.CLEAR, Map.of("pluginId", "com.example.mongodb", "connectionId", "local")).error());
        entry = (Map<?, ?>) ((List<?>) handle(MetadataCacheRequestHandler.LIST, Map.of()).result()).get(0);
        Assertions.assertEquals(false, entry.get("paused"));
    }

    @Test
    void badParamsAndUnknownPluginsAreValidationErrors() throws Exception
    {
        Assertions.assertEquals("VALIDATION", handle(MetadataCacheRequestHandler.SET_PAUSED, Map.of("pluginId", "com.example.mongodb", "connectionId", "local")).error()
                .code()
                .name());
        Assertions.assertEquals("VALIDATION", handle(MetadataCacheRequestHandler.REFRESH, Map.of("pluginId", "com.example.other", "connectionId", "local")).error()
                .code()
                .name());
        Assertions.assertEquals("VALIDATION", handle(MetadataCacheRequestHandler.CLEAR, Map.of("connectionId", "local")).error()
                .code()
                .name());
    }

    private BackendEnvelope handle(String method, Map<String, Object> params) throws Exception
    {
        EnvelopeCodec codec = new EnvelopeCodec(MapperUtils.MAPPER);
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        MetadataCacheRequestHandler handler = new MetadataCacheRequestHandler(method, new ResponseWriter(output, codec), metadataCaches, pluginId -> "com.example.mongodb".equals(pluginId) ? "MongoDB"
                : null);

        handler.handle(new BackendEnvelope(ProtocolVersion.V1_0_0, EnvelopeType.REQUEST, "req-metadata", null, method, params, null, null));

        FramedReader reader = new FramedReader(new ByteArrayInputStream(output.toByteArray()), _ ->
        {
        });
        return codec.decode(reader.readFrame());
    }
}
