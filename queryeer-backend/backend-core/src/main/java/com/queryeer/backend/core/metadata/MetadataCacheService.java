package com.queryeer.backend.core.metadata;

import static java.util.Objects.requireNonNull;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.util.HexFormat;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.function.BiConsumer;
import java.util.regex.Pattern;

import com.queryeer.backend.api.ConfigService;
import com.queryeer.backend.api.EventBus;
import com.queryeer.backend.api.Events;
import com.queryeer.backend.api.LoggerService;
import com.queryeer.backend.api.PluginActionRegistry;
import com.queryeer.backend.api.metadata.MetadataCache;
import com.queryeer.backend.api.metadata.MetadataCachePolicy;
import com.queryeer.backend.api.metadata.MetadataCacheRegistry;
import com.queryeer.backend.api.metadata.MetadataChange;
import com.queryeer.backend.api.metadata.MetadataCrawler;

/**
 * Every plugin's metadata cache (METADATA_CACHE_SPEC.md): hands each plugin its {@link MetadataCacheRegistry}, closes a plugin's cache before the plugin deactivates, and passes changes on to the
 * frontends. Files live in {@code <appDir>/metadata-cache/<pluginId>/}, or under {@value #DIRECTORY_KEY}.
 */
public final class MetadataCacheService implements AutoCloseable
{
    /** Overrides where the caches live. */
    public static final String DIRECTORY_KEY = "queryeer.metadataCache.dir";
    private static final String APP_DIR_KEY = "queryeer.app.dir";
    /** Plugin ids used as folder names as they are; anything else is hashed. */
    private static final Pattern PLAIN_ID = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]{0,99}");

    private final Path directory;
    private final LoggerService logger;
    private final Clock clock;
    private final boolean ticking;
    /** Interrupts crawls that run past their timeout. */
    private final ScheduledExecutorService watchdog;
    /** Where crawl results are stored and changes delivered: never a crawl's thread or the store's. */
    private final ExecutorService callbacks;
    private final Map<String, PluginMetadataCache> caches = new ConcurrentHashMap<>();
    private final Set<String> closedPlugins = ConcurrentHashMap.newKeySet();
    /** Plugins that registered, or are registering, their cache: once each. */
    private final Set<String> registered = ConcurrentHashMap.newKeySet();
    private volatile BiConsumer<String, MetadataChange> changeSink = (pluginId, change) ->
    {
    };
    private volatile boolean closed;

    public MetadataCacheService(Path directory, EventBus events, LoggerService logger)
    {
        this(directory, events, logger, Clock.systemUTC(), true);
    }

    /** @param ticking false to run ticks by hand, for tests */
    MetadataCacheService(Path directory, EventBus events, LoggerService logger, Clock clock, boolean ticking)
    {
        this.directory = requireNonNull(directory, "directory");
        this.logger = requireNonNull(logger, "logger");
        this.clock = requireNonNull(clock, "clock");
        this.ticking = ticking;
        this.watchdog = Executors.newSingleThreadScheduledExecutor(MetadataStore.daemonThreads("queryeer-metadata-watchdog"));
        this.callbacks = Executors.newCachedThreadPool(MetadataStore.daemonThreads("queryeer-metadata-events"));
        if (events != null)
        {
            events.subscribe(Events.SECURITY_SESSION_OPENED, event -> vaultOpened());
        }
    }

    /** Where the caches live: {@value #DIRECTORY_KEY} when set, else {@code <appDir>/metadata-cache}, else a folder in the temp directory. */
    public static Path directory(ConfigService config)
    {
        String configured = firstNonBlank(config != null ? config.get(DIRECTORY_KEY)
                : null, System.getProperty(DIRECTORY_KEY));
        if (configured != null)
        {
            return Path.of(configured);
        }
        String appDir = config != null ? config.get(APP_DIR_KEY)
                : null;
        return appDir == null
                || appDir.isBlank() ? Path.of(System.getProperty("java.io.tmpdir"), "queryeer-metadata-cache")
                        : Path.of(appDir.trim(), "metadata-cache");
    }

    /** The folder of a plugin's cache files; the Plugin Manager's uninstall deletes it. */
    public Path pluginDirectory(String pluginId)
    {
        return directory.resolve(PLAIN_ID.matcher(pluginId)
                .matches() ? pluginId
                        : sha256(pluginId));
    }

    /**
     * The registry a plugin's context hands out. {@code pluginActions} registers the plugin's {@code metadata.*} actions, which plugins themselves can't; {@code pluginLoader} is the context class
     * loader for the plugin's crawler.
     */
    public MetadataCacheRegistry forPlugin(String pluginId, ClassLoader pluginLoader, PluginActionRegistry pluginActions)
    {
        requireNonNull(pluginId, "pluginId");
        requireNonNull(pluginActions, "pluginActions");
        return (crawler, policy) -> register(pluginId, pluginLoader, pluginActions, crawler, policy);
    }

    /** Closes a plugin's cache: before it deactivates, or when it failed to activate. Its registry refuses registrations from then on. */
    public void closePlugin(String pluginId)
    {
        PluginMetadataCache cache;
        synchronized (this)
        {
            closedPlugins.add(pluginId);
            cache = caches.remove(pluginId);
        }
        if (cache != null)
        {
            cache.close();
        }
    }

    /** Where every cache's changes go, with the plugin's id: the frontends' {@code metadataCache.changed} notification. */
    public void setChangeSink(BiConsumer<String, MetadataChange> sink)
    {
        this.changeSink = requireNonNull(sink, "sink");
    }

    /** The registered cache of a plugin, if it is active. */
    public Optional<MetadataCache> cache(String pluginId)
    {
        return Optional.ofNullable(caches.get(pluginId));
    }

    Optional<PluginMetadataCache> pluginCache(String pluginId)
    {
        return Optional.ofNullable(caches.get(pluginId));
    }

    @Override
    public void close()
    {
        synchronized (this)
        {
            if (closed)
            {
                return;
            }
            closed = true;
        }
        for (String pluginId : Set.copyOf(caches.keySet()))
        {
            closePlugin(pluginId);
        }
        watchdog.shutdownNow();
        callbacks.shutdown();
    }

    private MetadataCache register(String pluginId, ClassLoader pluginLoader, PluginActionRegistry pluginActions, MetadataCrawler crawler, MetadataCachePolicy policy)
    {
        requireNonNull(crawler, "crawler");
        requireNonNull(policy, "policy");
        synchronized (this)
        {
            if (closed
                    || closedPlugins.contains(pluginId))
            {
                throw new IllegalStateException("Plugin '" + pluginId + "' is no longer active: its metadata cache can't be registered");
            }
            if (!registered.add(pluginId))
            {
                throw new IllegalStateException("Plugin '" + pluginId + "' has registered its metadata cache already");
            }
        }
        // Plugin code and file work, outside the lock
        int formatVersion = formatVersion(crawler, pluginLoader);
        MetadataStore store = new MetadataStore(pluginDirectory(pluginId), formatVersion, problem -> logger.warn("Metadata cache of " + pluginId + ": " + problem));
        PluginMetadataCache cache;
        try
        {
            // A file of another format is emptied before anything reads it
            store.prepareExisting();
            cache = new PluginMetadataCache(pluginId, crawler, policy, store, pluginLoader, clock, logger, watchdog, callbacks, (id, change) -> changeSink.accept(id, change), ticking);
        }
        catch (RuntimeException e)
        {
            store.close();
            throw e;
        }
        boolean closedMeanwhile;
        synchronized (this)
        {
            closedMeanwhile = closed
                    || closedPlugins.contains(pluginId);
            if (!closedMeanwhile)
            {
                caches.put(pluginId, cache);
            }
        }
        if (closedMeanwhile)
        {
            cache.close();
            throw new IllegalStateException("Plugin '" + pluginId + "' is no longer active: its metadata cache can't be registered");
        }
        try
        {
            MetadataActions.register(cache, pluginActions);
        }
        catch (RuntimeException e)
        {
            closePlugin(pluginId);
            throw e;
        }
        return cache;
    }

    private static int formatVersion(MetadataCrawler crawler, ClassLoader pluginLoader)
    {
        Thread thread = Thread.currentThread();
        ClassLoader previous = thread.getContextClassLoader();
        if (pluginLoader != null)
        {
            thread.setContextClassLoader(pluginLoader);
        }
        try
        {
            return crawler.formatVersion();
        }
        finally
        {
            thread.setContextClassLoader(previous);
        }
    }

    private void vaultOpened()
    {
        for (PluginMetadataCache cache : caches.values())
        {
            cache.vaultOpened();
        }
    }

    private static String firstNonBlank(String first, String second)
    {
        if (first != null
                && !first.isBlank())
        {
            return first.trim();
        }
        return second != null
                && !second.isBlank() ? second.trim()
                        : null;
    }

    private static String sha256(String value)
    {
        try
        {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256")
                            .digest(value.getBytes(StandardCharsets.UTF_8)));
        }
        catch (NoSuchAlgorithmException e)
        {
            throw new IllegalStateException(e);
        }
    }
}
