package com.queryeer.backend.core.metadata;

import static java.util.Objects.requireNonNull;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.function.BiConsumer;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import com.queryeer.backend.api.ConfigService;
import com.queryeer.backend.api.EventBus;
import com.queryeer.backend.api.Events;
import com.queryeer.backend.api.LoggerService;
import com.queryeer.backend.api.PluginActionRegistry;
import com.queryeer.backend.api.metadata.MetadataCache;
import com.queryeer.backend.api.metadata.MetadataCachePolicy;
import com.queryeer.backend.api.metadata.MetadataCacheRegistry;
import com.queryeer.backend.api.metadata.MetadataChange;
import com.queryeer.backend.api.metadata.MetadataCrawlOutcome;
import com.queryeer.backend.api.metadata.MetadataCrawler;
import com.queryeer.backend.api.metadata.MetadataLevelState;
import com.queryeer.backend.api.metadata.MetadataLevelStatus;

/**
 * Every plugin's metadata cache (METADATA_CACHE_SPEC.md): hands each plugin its {@link MetadataCacheRegistry}, closes a plugin's cache before the plugin deactivates, and passes changes on to the
 * frontends. Files live in {@code <appDir>/metadata-cache/<pluginId>/}, or under {@value #DIRECTORY_KEY}.
 */
public final class MetadataCacheService implements AutoCloseable
{
    /** Overrides where the caches live. */
    public static final String DIRECTORY_KEY = "queryeer.metadataCache.dir";
    private static final String APP_DIR_KEY = "queryeer.app.dir";
    /** In a hashed plugin folder: the plugin's id. */
    private static final String PLUGIN_ID_FILE = "plugin-id.txt";
    /** Plugin ids used as folder names as they are; anything else is hashed. In step with the app, whose uninstall deletes the folder (plugin-paths.ts). */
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
        try
        {
            if (cache != null)
            {
                cache.close();
            }
        }
        finally
        {
            // Its folder is free for the panel's own reads only once the cache has closed its files
            registered.remove(pluginId);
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

    // The Metadata panel (metadataCache.* protocol methods)

    /**
     * Every connection of every cache, for the Metadata panel: {@code [{ pluginId, pluginTitle, active, installed, connectionId, connectionTitle, paused, notResponding, diskBytes, levels }]}. Caches
     * of plugins that aren't active (disabled, failed) or not installed are read from their folders, with Clear as their only action. {@code pluginTitles} gives an installed plugin's title, null for
     * one that isn't installed.
     */
    public List<Map<String, Object>> list(String pluginIdFilter, String connectionIdFilter, Function<String, String> pluginTitles)
    {
        List<Map<String, Object>> entries = new ArrayList<>();
        // Folders a cache works on, also while it registers or closes: never opened from here
        Set<String> busyFolders = new HashSet<>();
        for (String pluginId : Set.copyOf(registered))
        {
            busyFolders.add(pluginDirectory(pluginId).getFileName()
                    .toString());
        }
        for (PluginMetadataCache cache : List.copyOf(caches.values()))
        {
            String pluginId = cache.pluginId();
            if (pluginIdFilter != null
                    && !pluginIdFilter.equals(pluginId))
            {
                continue;
            }
            Set<String> connectionIds = new LinkedHashSet<>(cache.connectionIds());
            connectionIds.addAll(cache.storedConnectionIds());
            for (String connectionId : connectionIds)
            {
                if (connectionIdFilter != null
                        && !connectionIdFilter.equals(connectionId))
                {
                    continue;
                }
                entries.add(entry(pluginId, title(pluginTitles, pluginId), true, true, connectionId, cache.connectionTitle(connectionId), cache.paused(connectionId), cache.notResponding(connectionId),
                        cache.diskBytes(connectionId), cache.status(connectionId)));
            }
        }
        for (Path folder : folders())
        {
            String folderName = folder.getFileName()
                    .toString();
            String pluginId = folderPluginId(folder);
            if (busyFolders.contains(folderName)
                    || (pluginIdFilter != null
                            && !pluginIdFilter.equals(pluginId)))
            {
                continue;
            }
            String pluginTitle = pluginTitles.apply(pluginId);
            try (MetadataStore store = new MetadataStore(folder, 0, problem -> logger.warn("Metadata cache of " + pluginId + ": " + problem), false))
            {
                for (MetadataStore.Meta meta : store.listFiles())
                {
                    if (meta.connectionId() == null
                            || (connectionIdFilter != null
                                    && !connectionIdFilter.equals(meta.connectionId())))
                    {
                        continue;
                    }
                    Instant now = clock.instant();
                    List<MetadataLevelStatus> levels = store.readLevels(meta.connectionId())
                            .stream()
                            .map(level -> storedStatus(meta.connectionId(), level, meta.paused(), now))
                            .toList();
                    entries.add(entry(pluginId, pluginTitle != null ? pluginTitle
                            : pluginId, false, pluginTitle != null, meta.connectionId(), meta.connectionId(), meta.paused(), false, store.fileSize(meta.connectionId()), levels));
                }
            }
            catch (RuntimeException e)
            {
                logger.warn("Listing the metadata cache folder " + folder + " failed: " + e.getMessage());
            }
        }
        return entries;
    }

    /** Crawls now: the level at {@code path}, or without a path the connection's root and every level with a usage score. Only for an active plugin's cache. */
    public void refresh(String pluginId, String connectionId, List<String> path)
    {
        PluginMetadataCache cache = activeCache(pluginId);
        if (path == null)
        {
            cache.refreshConnection(connectionId);
        }
        else
        {
            cache.refresh(connectionId, path, false);
        }
    }

    /** Deletes a connection's file; for an inactive or uninstalled plugin too. The next tick of an active plugin crawls it again. */
    public void clear(String pluginId, String connectionId)
    {
        PluginMetadataCache cache = caches.get(pluginId);
        if (cache != null)
        {
            cache.clearConnection(connectionId)
                    .join();
            return;
        }
        // Under the lock, so the plugin can't start registering its cache on the folder meanwhile
        synchronized (this)
        {
            if (registered.contains(pluginId))
            {
                throw new IllegalArgumentException("The metadata cache of plugin '" + pluginId + "' is starting or closing; try again");
            }
            Path folder = pluginDirectory(pluginId);
            if (!Files.isDirectory(folder))
            {
                throw new IllegalArgumentException("Plugin '" + pluginId + "' has no metadata cache");
            }
            try (MetadataStore store = new MetadataStore(folder, 0, problem -> logger.warn("Metadata cache of " + pluginId + ": " + problem), false))
            {
                store.clear(connectionId)
                        .join();
            }
        }
    }

    /** The plugin a folder belongs to: its name, or for a hashed one the id written next to the files. */
    private String folderPluginId(Path folder)
    {
        String name = folder.getFileName()
                .toString();
        Path marker = folder.resolve(PLUGIN_ID_FILE);
        if (Files.isRegularFile(marker))
        {
            try
            {
                String pluginId = Files.readString(marker, StandardCharsets.UTF_8)
                        .trim();
                if (!pluginId.isEmpty()
                        && pluginDirectory(pluginId).getFileName()
                                .toString()
                                .equals(name))
                {
                    return pluginId;
                }
            }
            catch (IOException e)
            {
                // The folder's name, then
            }
        }
        return name;
    }

    /** Pauses or resumes a connection's background crawls. Only for an active plugin's cache. */
    public void setPaused(String pluginId, String connectionId, boolean paused)
    {
        activeCache(pluginId).setPaused(connectionId, paused)
                .join();
    }

    private PluginMetadataCache activeCache(String pluginId)
    {
        PluginMetadataCache cache = pluginId == null ? null
                : caches.get(pluginId);
        if (cache == null)
        {
            throw new IllegalArgumentException("Plugin '" + pluginId + "' has no active metadata cache");
        }
        return cache;
    }

    private List<Path> folders()
    {
        if (!Files.isDirectory(directory))
        {
            return List.of();
        }
        try (Stream<Path> children = Files.list(directory))
        {
            return children.filter(Files::isDirectory)
                    .sorted()
                    .toList();
        }
        catch (IOException e)
        {
            logger.warn("Listing " + directory + " failed: " + e.getMessage());
            return List.of();
        }
    }

    private static String title(Function<String, String> pluginTitles, String pluginId)
    {
        String title = pluginTitles.apply(pluginId);
        return title != null ? title
                : pluginId;
    }

    private static Map<String, Object> entry(String pluginId, String pluginTitle, boolean active, boolean installed, String connectionId, String connectionTitle, boolean paused, boolean notResponding,
            long diskBytes, List<MetadataLevelStatus> levels)
    {
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("pluginId", pluginId);
        entry.put("pluginTitle", pluginTitle);
        entry.put("active", active);
        entry.put("installed", installed);
        entry.put("connectionId", connectionId);
        entry.put("connectionTitle", connectionTitle);
        entry.put("paused", paused);
        entry.put("notResponding", notResponding);
        entry.put("diskBytes", diskBytes);
        entry.put("levels", MetadataJson.statuses(levels));
        return entry;
    }

    /** How the level's last crawl went by what is stored; the vault isn't stored, so a vault-locked crawl is the caller's to tell. */
    static MetadataCrawlOutcome storedOutcome(LevelRecord level)
    {
        if (level.consecutiveFailures() > 0)
        {
            return MetadataCrawlOutcome.FAILED;
        }
        return level.lastSuccessAt() == null ? MetadataCrawlOutcome.NONE
                : MetadataCrawlOutcome.SUCCEEDED;
    }

    /** A level of a cache whose plugin isn't active: what is stored, without crawls in progress or the vault. */
    private static MetadataLevelStatus storedStatus(String connectionId, LevelRecord level, boolean paused, Instant now)
    {
        MetadataLevelState state;
        if (paused)
        {
            state = MetadataLevelState.PAUSED;
        }
        else if (level.consecutiveFailures() > 0)
        {
            state = MetadataLevelState.FAILED;
        }
        else if (level.lastSuccessAt() == null
                || level.nextDueAt() == null
                || !level.nextDueAt()
                        .isAfter(now))
        {
            state = MetadataLevelState.DUE;
        }
        else
        {
            state = MetadataLevelState.FRESH;
        }
        return new MetadataLevelStatus(connectionId, level.path(), state, storedOutcome(level), level.lastSuccessAt(), level.lastAttemptAt(), level.lastFailureAt(), level.nextDueAt(),
                level.consecutiveFailures(), MetadataSchedule.decay(level.usageScore(), level.lastUsedAt(), now), level.nodeCount(), level.truncated(), level.revision(), level.lastError());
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
        Path folder = pluginDirectory(pluginId);
        if (!folder.getFileName()
                .toString()
                .equals(pluginId))
        {
            // A hashed folder: the panel finds the plugin by this file
            try
            {
                Files.createDirectories(folder);
                Files.writeString(folder.resolve(PLUGIN_ID_FILE), pluginId, StandardCharsets.UTF_8);
            }
            catch (IOException e)
            {
                logger.warn("Writing the plugin id of the metadata cache folder " + folder + " failed: " + e.getMessage());
            }
        }
        MetadataStore store = new MetadataStore(folder, formatVersion, problem -> logger.warn("Metadata cache of " + pluginId + ": " + problem));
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
