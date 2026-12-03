package com.queryeer.example.metadata;

import java.time.Duration;
import java.util.List;

import com.queryeer.backend.api.BackendPlugin;
import com.queryeer.backend.api.BackendPluginContext;
import com.queryeer.backend.api.Events;
import com.queryeer.backend.api.PluginDescriptor;
import com.queryeer.backend.api.metadata.MetadataCachePolicy;
import com.queryeer.backend.api.metadata.MetadataCachePolicy.UsageTier;

/**
 * Registers a metadata cache filled by {@link FakeCrawler}. The policy is much shorter than the defaults, so the Metadata panel shows crawls, failures and backoff within minutes.
 */
public final class FakeMetadataBackendPlugin implements BackendPlugin
{
    @Override
    public void activate(BackendPluginContext context, PluginDescriptor descriptor)
    {
        MetadataCachePolicy policy = MetadataCachePolicy.defaults()
                .withRootInterval(Duration.ofSeconds(30))
                .withLevelIntervals(List.of(new UsageTier(0.5d, Duration.ofMinutes(1)), new UsageTier(0d, Duration.ofMinutes(5))))
                .withCrawlTimeout(Duration.ofSeconds(10))
                .withMaxNodesPerCrawl(500);
        FakeCrawler crawler = new FakeCrawler();
        context.events()
                .subscribe(Events.SECURITY_SESSION_OPENED, event -> crawler.vaultOpened(true));
        context.events()
                .subscribe(Events.SECURITY_SESSION_CLOSED, event -> crawler.vaultOpened(false));
        context.metadataCache()
                .register(crawler, policy);
        context.logger()
                .info("Activated the fake metadata cache example plugin");
    }
}
