package com.queryeer.backend.api.metadata;

/**
 * Hears about changes of a plugin's metadata cache ({@link MetadataCache#addListener(MetadataChangeListener)}), e.g. to keep an index or a catalog of the plugin's own in step with it.
 *
 * @since 0.26.0
 */
@FunctionalInterface
public interface MetadataChangeListener
{
    /** Called on a core thread, one change at a time per cache, in the order they happened. Keep it short; read the cache from here if needed. An exception is logged and ignored. */
    void changed(MetadataChange change);
}
