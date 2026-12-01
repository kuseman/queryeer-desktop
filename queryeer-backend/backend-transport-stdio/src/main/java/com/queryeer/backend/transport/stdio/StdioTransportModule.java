package com.queryeer.backend.transport.stdio;

import static java.util.Objects.requireNonNull;

import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.function.Supplier;

import com.queryeer.backend.api.ChangelogRegistry;
import com.queryeer.backend.api.ConfigService;
import com.queryeer.backend.api.EventBus;
import com.queryeer.backend.api.FileRegistry;
import com.queryeer.backend.api.LargeValueStore;
import com.queryeer.backend.api.PluginDescriptor;
import com.queryeer.backend.api.QueryEngineRegistry;
import com.queryeer.backend.contract.runtime.RuntimeStatusResult;
import com.queryeer.backend.core.PluginActionService;
import com.queryeer.backend.core.engine.EngineInvokeService;
import com.queryeer.backend.core.metadata.MetadataCacheService;
import com.queryeer.backend.core.metadata.MetadataJson;
import com.queryeer.backend.core.query.QueryExecutionService;
import com.queryeer.backend.core.security.SecuritySession;

import tools.jackson.databind.ObjectMapper;

public final class StdioTransportModule
{
    public RunningTransport create(InputStream input, OutputStream output, ObjectMapper objectMapper, QueryEngineRegistry queryEngines, FileRegistry fileRegistry, EventBus events,
            Supplier<RuntimeStatusResult> runtimeStatusSupplier, long startedAt, ConfigService configService, SecuritySession securitySession, ChangelogRegistry changelogRegistry,
            Function<String, PluginDescriptor> descriptorLookup, LargeValueStore largeValueStore)
    {
        return create(input, output, objectMapper, queryEngines, fileRegistry, events, runtimeStatusSupplier, startedAt, configService, securitySession, changelogRegistry, descriptorLookup,
                largeValueStore, new PluginActionService());
    }

    /** As above, with the plugins' backend actions ({@code plugin.invoke}). */
    public RunningTransport create(InputStream input, OutputStream output, ObjectMapper objectMapper, QueryEngineRegistry queryEngines, FileRegistry fileRegistry, EventBus events,
            Supplier<RuntimeStatusResult> runtimeStatusSupplier, long startedAt, ConfigService configService, SecuritySession securitySession, ChangelogRegistry changelogRegistry,
            Function<String, PluginDescriptor> descriptorLookup, LargeValueStore largeValueStore, PluginActionService pluginActions)
    {
        return create(input, output, objectMapper, queryEngines, fileRegistry, events, runtimeStatusSupplier, startedAt, configService, securitySession, changelogRegistry, descriptorLookup,
                largeValueStore, pluginActions, null);
    }

    /**
     * As above, with the plugins' metadata caches: the Metadata panel's {@code metadataCache.*} methods, and their changes sent as {@code metadataCache.changed} notifications. Without caches (null)
     * neither is there.
     */
    public RunningTransport create(InputStream input, OutputStream output, ObjectMapper objectMapper, QueryEngineRegistry queryEngines, FileRegistry fileRegistry, EventBus events,
            Supplier<RuntimeStatusResult> runtimeStatusSupplier, long startedAt, ConfigService configService, SecuritySession securitySession, ChangelogRegistry changelogRegistry,
            Function<String, PluginDescriptor> descriptorLookup, LargeValueStore largeValueStore, PluginActionService pluginActions, MetadataCacheService metadataCaches)
    {
        requireNonNull(pluginActions, "pluginActions");
        requireNonNull(configService, "configService");
        requireNonNull(events, "events");
        requireNonNull(changelogRegistry, "changelogRegistry");
        requireNonNull(largeValueStore, "largeValueStore");

        EnvelopeCodec codec = new EnvelopeCodec(objectMapper);
        ResponseWriter responseWriter = new ResponseWriter(output, codec);
        NotificationPublisher notificationPublisher = new NotificationPublisher(responseWriter);
        QueryExecutionService queryExecutionService = new QueryExecutionService(queryEngines);
        EngineInvokeService engineInvokeService = new EngineInvokeService(queryEngines);

        List<RequestHandler> handlers = new ArrayList<>(List.of(new HandshakeRequestHandler(responseWriter), new RuntimeStatusRequestHandler(responseWriter, codec, runtimeStatusSupplier),
                new SecuritySessionOpenRequestHandler(responseWriter, codec, securitySession, events), new SecuritySessionCloseRequestHandler(responseWriter, securitySession, events),
                new SecurityVaultChangedRequestHandler(responseWriter, codec, securitySession), new HealthPingRequestHandler(startedAt, responseWriter, codec),
                new QueryExecuteRequestHandler(responseWriter, codec, queryExecutionService, notificationPublisher, largeValueStore),
                new QueryCancelRequestHandler(responseWriter, codec, queryExecutionService), new QueryLargeValueReadRequestHandler(responseWriter, codec, largeValueStore),
                new EngineInvokeRequestHandler(responseWriter, codec, engineInvokeService), new PluginInvokeRequestHandler(responseWriter, codec, pluginActions),
                new FileOpenRequestHandler(responseWriter, codec, fileRegistry), new FileCloseRequestHandler(responseWriter, codec, fileRegistry, largeValueStore),
                new AboutPluginChangelogsRequestHandler(responseWriter, changelogRegistry, descriptorLookup)));
        if (metadataCaches != null)
        {
            handlers.addAll(MetadataCacheRequestHandler.all(responseWriter, metadataCaches, pluginId ->
            {
                PluginDescriptor descriptor = descriptorLookup.apply(pluginId);
                return descriptor == null ? null
                        : descriptor.name();
            }));
            metadataCaches.setChangeSink((pluginId, change) ->
            {
                Map<String, Object> params = new LinkedHashMap<>();
                params.put("pluginId", pluginId);
                params.putAll(MetadataJson.change(change));
                notificationPublisher.publish(MetadataCacheRequestHandler.CHANGED, params);
            });
        }

        RequestDispatcher requestDispatcher = new RequestDispatcher(responseWriter, handlers);

        List<NotificationHandler> notificationHandlers = List.of(new FileChangeNotificationHandler(codec, fileRegistry), new SettingsModuleChangedNotificationHandler(codec, configService, events));
        NotificationDispatcher notificationDispatcher = new NotificationDispatcher(notificationHandlers);

        StdioTransportServer transportServer = new StdioTransportServer(input, codec, responseWriter, requestDispatcher, notificationDispatcher);
        responseWriter.onBrokenPipe(transportServer::stop);
        return new RunningTransport(transportServer);
    }

    public RunningTransport create(InputStream input, OutputStream output, ObjectMapper objectMapper, QueryEngineRegistry queryEngines, FileRegistry fileRegistry, EventBus events,
            Supplier<RuntimeStatusResult> runtimeStatusSupplier, long startedAt)
    {
        return create(input, output, objectMapper, queryEngines, fileRegistry, events, runtimeStatusSupplier, startedAt, null, new SecuritySession(), new EmptyChangelogRegistry(), _ -> null,
                LargeValueStore.inlineOnly());
    }

    public RunningTransport create(InputStream input, OutputStream output, ObjectMapper objectMapper, QueryEngineRegistry queryEngines, FileRegistry fileRegistry, EventBus events,
            Supplier<RuntimeStatusResult> runtimeStatusSupplier, long startedAt, ConfigService configService)
    {
        return create(input, output, objectMapper, queryEngines, fileRegistry, events, runtimeStatusSupplier, startedAt, configService, new SecuritySession(), new EmptyChangelogRegistry(), _ -> null,
                LargeValueStore.inlineOnly());
    }

    public RunningTransport create(InputStream input, OutputStream output, ObjectMapper objectMapper, QueryEngineRegistry queryEngines, FileRegistry fileRegistry, EventBus events,
            Supplier<RuntimeStatusResult> runtimeStatusSupplier, long startedAt, ConfigService configService, SecuritySession securitySession)
    {
        return create(input, output, objectMapper, queryEngines, fileRegistry, events, runtimeStatusSupplier, startedAt, configService, securitySession, new EmptyChangelogRegistry(), _ -> null,
                LargeValueStore.inlineOnly());
    }

    private static final class EmptyChangelogRegistry implements ChangelogRegistry
    {
        @Override
        public void registerChangelog(String pluginId, String changelog)
        {
        }

        @Override
        public List<String> pluginIds()
        {
            return List.of();
        }

        @Override
        public String getChangelog(String pluginId)
        {
            return null;
        }
    }

    public static final class RunningTransport
    {
        private final StdioTransportServer transportServer;

        RunningTransport(StdioTransportServer transportServer)
        {
            this.transportServer = transportServer;
        }

        public void start() throws java.io.IOException
        {
            transportServer.start();
        }

        public boolean isStopped()
        {
            return transportServer.isStopped();
        }

        public long lastFrameAtNanos()
        {
            return transportServer.lastFrameAtNanos();
        }
    }
}
