package com.queryeer.backend.plugin.payloadbuilder;

import java.io.IOException;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import org.apache.commons.io.IOUtils;

import com.queryeer.backend.api.BackendPlugin;
import com.queryeer.backend.api.BackendPluginContext;
import com.queryeer.backend.api.LargeValueStore;
import com.queryeer.backend.api.PluginDescriptor;
import com.queryeer.backend.api.parse.IncrementalParseSessionService;
import com.queryeer.backend.queryengine.sql.parser.TreeSitterSqlParseFunction;

import se.kuseman.payloadbuilder.core.Payloadbuilder;

public final class PayloadbuilderBackendPlugin implements BackendPlugin
{
    @Override
    public void activate(BackendPluginContext context, PluginDescriptor descriptor)
    {
        // The jdbc catalog comes from queryengine.payloadbuilder.jdbc, which registers it here when the JDBC engine is there too
        PayloadbuilderCatalogProviderRegistry registry = PayloadbuilderCatalogProviderRegistry.defaults(context.logger()::info);

        // Register in PluginServiceRegistry so external plugins can contribute catalogs
        context.services()
                .register(com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogProviderRegistry.class, registry);

        LargeValueStore largeValueStore = context.services()
                .get(LargeValueStore.class);
        PayloadbuilderQueryEngineProvider provider = new PayloadbuilderQueryEngineProvider(context.config(), context.payloadMapper(), registry, context.services()
                .get(IncrementalParseSessionService.class), new TreeSitterSqlParseFunction(),
                largeValueStore != null ? largeValueStore
                        : LargeValueStore.inlineOnly());
        context.queryEngines()
                .register(provider);
        context.fileSessions()
                .register(provider);
        context.logger()
                .info("Activated payloadbuilder backend plugin");

        String plbChangeLog = getPayloadbuilderChangeLog();
        if (plbChangeLog != null)
        {
            context.changelogs()
                    .registerChangelog(descriptor.id(), plbChangeLog);
        }
    }

    /** Payloadbuilder's changelog, or null when its jar has none: only its release build generates one, a locally built snapshot doesn't. */
    private String getPayloadbuilderChangeLog()
    {
        URL changelog = Payloadbuilder.class.getResource("/CHANGELOG.md");
        if (changelog == null)
        {
            return null;
        }
        try
        {
            return IOUtils.toString(changelog, StandardCharsets.UTF_8);
        }
        catch (IOException e)
        {
            return "";
        }
    }
}
