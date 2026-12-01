package com.queryeer.backend.api.metadata;

/**
 * Registers a plugin's metadata cache. Reached through {@link com.queryeer.backend.api.BackendPluginContext#metadataCache()}; one cache per plugin.
 *
 * @since 0.26.0
 */
public interface MetadataCacheRegistry
{
    /**
     * Registers the plugin's cache, starts its background crawls, and registers the {@code metadata.*} actions its frontend calls. Throws {@link IllegalStateException} when called twice. When the
     * plugin deactivates, the cache closes before the plugin's own deactivate runs: crawls are interrupted, pending writes finish, files close. So a crawler may use clients the plugin closes in
     * deactivate. Register early in activate, and hand the cache to the plugin's extensions (e.g. a payloadbuilder catalog) with their state.
     */
    MetadataCache register(MetadataCrawler crawler, MetadataCachePolicy policy);
}
