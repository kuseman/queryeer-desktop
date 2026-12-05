package com.queryeer.backend.core.metadata;

import static java.util.Objects.requireNonNull;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BiConsumer;
import java.util.function.Supplier;

import com.queryeer.backend.api.ErrorMessages;
import com.queryeer.backend.api.LoggerService;
import com.queryeer.backend.api.SecuritySessionClosedException;
import com.queryeer.backend.api.metadata.MetadataCache;
import com.queryeer.backend.api.metadata.MetadataCachePolicy;
import com.queryeer.backend.api.metadata.MetadataChange;
import com.queryeer.backend.api.metadata.MetadataChangeListener;
import com.queryeer.backend.api.metadata.MetadataCrawlOutcome;
import com.queryeer.backend.api.metadata.MetadataCrawler;
import com.queryeer.backend.api.metadata.MetadataLevelState;
import com.queryeer.backend.api.metadata.MetadataLevelStatus;
import com.queryeer.backend.api.metadata.MetadataMatch;
import com.queryeer.backend.api.metadata.MetadataNode;
import com.queryeer.backend.api.metadata.MetadataQuery;
import com.queryeer.backend.api.metadata.MetadataSnapshot;

/**
 * One plugin's metadata cache: the crawl coordinator over its {@link MetadataStore} (METADATA_CACHE_SPEC.md).
 *
 * <ul>
 * <li>A tick every 10 seconds keeps each connection's root fresh and crawls the levels with a usage score that are due, at most {@link MetadataCachePolicy#maxParallelCrawls()} at once. A crawl the
 * user asked for doesn't count against those slots.</li>
 * <li>A level is never crawled twice at once. A crawl that runs past the policy's timeout is interrupted and counted as a failure, and its slot is freed; the level isn't crawled again until its
 * thread ends, and a connection whose thread ignores the interrupt shows as not responding and gets no background crawls.</li>
 * <li>Failures back off per level. Two root failures in a row make the connection unhealthy until a root crawl succeeds: only the root is crawled in the background then.</li>
 * <li>A crawl that needs the locked vault is skipped without counting as a failure, and crawled again once the vault opens. An explicit crawl lets the exception through, so the user is asked to
 * unlock.</li>
 * <li>A changed fingerprint empties the connection's cache, keeping its pause; a connection missing from the crawler's list for 10 minutes has its file deleted.</li>
 * </ul>
 * Plugin code (the crawler) runs with the plugin's class loader as the context class loader.
 */
final class PluginMetadataCache implements MetadataCache
{
    static final Duration TICK_INTERVAL = Duration.ofSeconds(10);
    static final Duration REMOVAL_GRACE = Duration.ofMinutes(10);
    static final Duration REMOVAL_CHECK_INTERVAL = Duration.ofMinutes(1);
    static final Duration USAGE_THROTTLE = Duration.ofSeconds(30);
    /** How long a timed-out crawl's thread may take to stop before its connection shows as not responding. */
    static final Duration NOT_RESPONDING_AFTER = Duration.ofSeconds(5);
    static final int UNHEALTHY_AFTER_ROOT_FAILURES = 2;
    /** How much longer than the crawl timeout a caller waits for an explicit crawl, for storing it. */
    private static final Duration WAIT_MARGIN = Duration.ofSeconds(15);
    private static final List<String> ROOT = List.of();

    private final String pluginId;
    private final MetadataCrawler crawler;
    private final MetadataCachePolicy policy;
    private final MetadataStore store;
    private final ClassLoader pluginLoader;
    private final Clock clock;
    private final LoggerService logger;
    private final ScheduledExecutorService watchdog;
    private final Executor callbacks;
    private final BiConsumer<String, MetadataChange> sink;
    private final ExecutorService crawlThreads;
    /** Null when ticks are run by hand (tests). */
    private final ScheduledExecutorService ticker;
    private final SerialExecutor notifier;
    private final Semaphore backgroundSlots;
    private final Map<LevelId, Crawl> running = new ConcurrentHashMap<>();
    private final Map<String, ConnectionState> connections = new ConcurrentHashMap<>();
    private final List<MetadataChangeListener> listeners = new CopyOnWriteArrayList<>();
    private final Object tickLock = new Object();
    /** Raised each time the vault opens: a crawl that started before and finds it locked doesn't mark its level vault-locked. */
    private final AtomicLong vaultOpenings = new AtomicLong();
    private volatile List<String> knownConnectionIds = List.of();
    /** Guarded by {@link #tickLock}. */
    private Instant lastRemovalCheck;
    private volatile boolean closed;

    /** A level of a connection: its path as a store key. */
    record LevelId(String connectionId, String pathKey)
    {
    }

    /** What a finished crawl means for a caller that waited for it. */
    private record Outcome(SecuritySessionClosedException vaultLocked)
    {
        static final Outcome DONE = new Outcome(null);
    }

    /** What the crawler returned, threw, or that it timed out. */
    private record Attempt(List<MetadataNode> nodes, Throwable error, boolean timedOut)
    {
    }

    private static final class Crawl
    {
        final LevelId level;
        final List<String> path;
        final Instant startedAt;
        final long vaultOpening;
        final CompletableFuture<Attempt> attempt = new CompletableFuture<>();
        final CompletableFuture<Outcome> outcome = new CompletableFuture<>();
        volatile Future<?> task;
        /** Guarded by this crawl: set together with completing the attempt, so a thread that ends and a timeout never both settle it. */
        boolean timedOut;
        boolean threadEnded;
        /** Guarded by this crawl: the attempt's result or failure is stored. */
        boolean stored;
        volatile Instant timedOutAt;

        Crawl(LevelId level, List<String> path, Instant startedAt, long vaultOpening)
        {
            this.level = level;
            this.path = path;
            this.startedAt = startedAt;
            this.vaultOpening = vaultOpening;
        }

        synchronized boolean abandoned()
        {
            return timedOut
                    && !threadEnded;
        }

        /** Marks the thread ended; whether the crawl is now over (its result stored too), so it leaves the running crawls. */
        synchronized boolean threadEnded()
        {
            threadEnded = true;
            return stored;
        }

        /** Marks the result stored; whether the crawl is now over (its thread ended too: always, unless it timed out). */
        synchronized boolean stored()
        {
            stored = true;
            return threadEnded;
        }
    }

    /** What is kept in memory about a connection; {@code paused} and the fingerprint mirror the file's {@code meta}. */
    private static final class ConnectionState
    {
        volatile boolean metaLoaded;
        volatile boolean paused;
        volatile String storedFingerprint;
        volatile Instant missingSince;
        final Set<String> vaultLocked = ConcurrentHashMap.newKeySet();
        final Map<String, Instant> lastUsage = new ConcurrentHashMap<>();
    }

    PluginMetadataCache(String pluginId, MetadataCrawler crawler, MetadataCachePolicy policy, MetadataStore store, ClassLoader pluginLoader, Clock clock, LoggerService logger,
            ScheduledExecutorService watchdog, Executor callbacks, BiConsumer<String, MetadataChange> sink, boolean ticking)
    {
        this.pluginId = requireNonNull(pluginId, "pluginId");
        this.crawler = requireNonNull(crawler, "crawler");
        this.policy = requireNonNull(policy, "policy");
        this.store = requireNonNull(store, "store");
        this.pluginLoader = pluginLoader;
        this.clock = requireNonNull(clock, "clock");
        this.logger = requireNonNull(logger, "logger");
        this.watchdog = requireNonNull(watchdog, "watchdog");
        this.callbacks = requireNonNull(callbacks, "callbacks");
        this.sink = requireNonNull(sink, "sink");
        this.crawlThreads = Executors.newCachedThreadPool(MetadataStore.daemonThreads("queryeer-metadata-crawl-" + pluginId));
        this.notifier = new SerialExecutor(callbacks);
        this.backgroundSlots = new Semaphore(policy.maxParallelCrawls());
        if (ticking)
        {
            this.ticker = Executors.newSingleThreadScheduledExecutor(MetadataStore.daemonThreads("queryeer-metadata-tick-" + pluginId));
            ticker.scheduleWithFixedDelay(this::tick, 2_000L, TICK_INTERVAL.toMillis(), TimeUnit.MILLISECONDS);
        }
        else
        {
            this.ticker = null;
        }
    }

    String pluginId()
    {
        return pluginId;
    }

    // MetadataCache

    @Override
    public Optional<MetadataSnapshot> snapshot(String connectionId, List<String> path, int depth)
    {
        requireNonNull(connectionId, "connectionId");
        List<String> levelPath = List.copyOf(requireNonNull(path, "path"));
        Optional<MetadataStore.StoredLevel> stored = store.readLevel(connectionId, levelPath, Math.max(1, depth));
        if (stored.isEmpty()
                || stored.get()
                        .level()
                        .lastSuccessAt() == null)
        {
            return Optional.empty();
        }
        return Optional.of(toSnapshot(connectionId, stored.get()));
    }

    @Override
    public List<MetadataMatch> find(String connectionId, MetadataQuery query)
    {
        requireNonNull(connectionId, "connectionId");
        return store.find(connectionId, requireNonNull(query, "query"));
    }

    @Override
    public List<MetadataLevelStatus> status(String connectionId)
    {
        requireNonNull(connectionId, "connectionId");
        Instant now = clock.instant();
        List<LevelRecord> levels = store.readLevels(connectionId);
        LevelRecord root = levels.stream()
                .filter(LevelRecord::root)
                .findFirst()
                .orElse(LevelRecord.empty(ROOT));
        List<MetadataLevelStatus> result = new ArrayList<>();
        result.add(status(connectionId, root, root, now, null));
        for (LevelRecord level : levels)
        {
            if (!level.root())
            {
                result.add(status(connectionId, level, root, now, null));
            }
        }
        return result;
    }

    @Override
    public void recordUsage(String connectionId, List<String> path)
    {
        requireNonNull(connectionId, "connectionId");
        List<String> levelPath = List.copyOf(requireNonNull(path, "path"));
        if (closed)
        {
            return;
        }
        Instant now = clock.instant();
        ConnectionState state = state(connectionId);
        String key = MetadataPaths.key(levelPath);
        // Atomic, so two uses at once count once
        boolean[] counted = new boolean[1];
        state.lastUsage.compute(key, (ignored, last) ->
        {
            if (last != null
                    && now.isBefore(last.plus(USAGE_THROTTLE)))
            {
                return last;
            }
            counted[0] = true;
            return now;
        });
        if (!counted[0])
        {
            return;
        }
        store.recordUsageIfListed(connectionId, levelPath, now)
                .whenComplete((level, error) ->
                {
                    if (error != null)
                    {
                        warn("Recording the use of " + describe(connectionId, levelPath) + " failed", error);
                    }
                    else if (level == null)
                    {
                        // Not a level the cache lists: not throttled, so a use right after the crawl that lists it counts
                        state.lastUsage.remove(key, now);
                    }
                    else if (level.lastAttemptAt() == null)
                    {
                        // A level used for the first time: crawled without waiting for the next tick
                        requestTick();
                    }
                });
    }

    @Override
    public Optional<MetadataSnapshot> refresh(String connectionId, List<String> path, boolean wait)
    {
        requireNonNull(connectionId, "connectionId");
        List<String> levelPath = List.copyOf(requireNonNull(path, "path"));
        if (closed)
        {
            throw new IllegalStateException("The metadata cache of " + pluginId + " is closed");
        }
        CompletableFuture<Outcome> outcome = startCrawl(connectionId, levelPath, false);
        if (!wait)
        {
            return Optional.empty();
        }
        Outcome result = awaitOutcome(outcome);
        if (result != null
                && result.vaultLocked() != null)
        {
            throw new SecuritySessionClosedException(result.vaultLocked()
                    .getMessage());
        }
        return Optional.of(storedOrEmpty(connectionId, levelPath, 1));
    }

    @Override
    public void invalidate(String connectionId)
    {
        requireNonNull(connectionId, "connectionId");
        clearConnection(connectionId);
    }

    @Override
    public void addListener(MetadataChangeListener listener)
    {
        listeners.add(requireNonNull(listener, "listener"));
    }

    @Override
    public void removeListener(MetadataChangeListener listener)
    {
        listeners.remove(listener);
    }

    // Used by the actions and the panel

    /** The connections the crawler lists, as of the last tick; asks the crawler before the first. */
    List<String> connectionIds()
    {
        List<String> known = knownConnectionIds;
        if (!known.isEmpty())
        {
            return known;
        }
        List<String> listed = readConnectionIds();
        return listed != null ? listed
                : List.of();
    }

    /** The connections that have a file, e.g. one the crawler no longer lists, within its 10 minutes of grace. */
    List<String> storedConnectionIds()
    {
        return store.listFiles()
                .stream()
                .map(MetadataStore.Meta::connectionId)
                .filter(id -> id != null)
                .toList();
    }

    String connectionTitle(String connectionId)
    {
        try
        {
            String title = withPluginLoader(() -> crawler.connectionTitle(connectionId));
            return title == null
                    || title.isBlank() ? connectionId
                            : title;
        }
        catch (Throwable e)
        {
            return connectionId;
        }
    }

    boolean paused(String connectionId)
    {
        ConnectionState state = state(connectionId);
        loadMeta(connectionId, state);
        return state.paused;
    }

    boolean notResponding(String connectionId)
    {
        Instant now = clock.instant();
        return running.values()
                .stream()
                .anyMatch(crawl -> crawl.level.connectionId()
                        .equals(connectionId)
                        && crawl.abandoned()
                        && crawl.timedOutAt != null
                        && !now.isBefore(crawl.timedOutAt.plus(NOT_RESPONDING_AFTER)));
    }

    /** The size of the connection's file on disk, 0 without one. */
    long diskBytes(String connectionId)
    {
        return store.fileSize(connectionId);
    }

    /** Pauses or resumes a connection's background crawls; kept in the file, so it survives restarts. */
    CompletableFuture<Void> setPaused(String connectionId, boolean paused)
    {
        ConnectionState state = state(connectionId);
        // Loaded first, so the stored fingerprint is known too
        loadMeta(connectionId, state);
        state.paused = paused;
        return store.setPaused(connectionId, paused)
                .whenComplete((ignored, error) ->
                {
                    if (error != null)
                    {
                        warn("Storing the pause of " + connectionId + " failed", error);
                    }
                    notifyChange(connectionId, ROOT, false, null);
                    if (!paused)
                    {
                        requestTick();
                    }
                });
    }

    /**
     * The panel's Refresh of a connection: the root and every level with a usage score, now, also when paused. The root starts at once; the levels follow, at most the policy's
     * {@link MetadataCachePolicy#maxParallelCrawls()} at a time, so a connection with hundreds of used collections isn't sampled all at once.
     */
    void refreshConnection(String connectionId)
    {
        startCrawl(connectionId, ROOT, false);
        List<List<String>> paths = store.readLevels(connectionId)
                .stream()
                .filter(level -> !level.root()
                        && level.usageScore() > 0d)
                .map(LevelRecord::path)
                .toList();
        if (paths.isEmpty())
        {
            return;
        }
        callbacks.execute(() ->
        {
            Semaphore permits = new Semaphore(policy.maxParallelCrawls());
            for (List<String> path : paths)
            {
                if (closed)
                {
                    return;
                }
                permits.acquireUninterruptibly();
                startCrawl(connectionId, path, false).whenComplete((outcome, error) -> permits.release());
            }
        });
    }

    /** Deletes a connection's file (Clear, a removed connection, {@link #invalidate(String)}); the next tick crawls it again. */
    CompletableFuture<Void> clearConnection(String connectionId)
    {
        connections.remove(connectionId);
        return store.clear(connectionId)
                .whenComplete((ignored, error) ->
                {
                    if (error != null)
                    {
                        warn("Clearing the metadata cache of " + connectionId + " failed", error);
                    }
                    // Again: a tick between the two may have loaded the pause from the file before it was deleted
                    connections.remove(connectionId);
                    notifyChange(connectionId, ROOT, true, null);
                    requestTick();
                });
    }

    /** The vault opened: levels skipped because it was locked are crawled at once. A crawl that started before and finds the vault locked doesn't mark its level again. */
    void vaultOpened()
    {
        vaultOpenings.incrementAndGet();
        for (ConnectionState state : connections.values())
        {
            state.vaultLocked.clear();
        }
        requestTick();
    }

    /** Stops the crawls (interrupting them), finishes the pending writes and closes the files. Called before the plugin's own deactivate. */
    void close()
    {
        if (closed)
        {
            return;
        }
        closed = true;
        if (ticker != null)
        {
            ticker.shutdownNow();
        }
        for (Crawl crawl : running.values())
        {
            Future<?> task = crawl.task;
            if (task != null)
            {
                task.cancel(true);
            }
        }
        crawlThreads.shutdownNow();
        try
        {
            crawlThreads.awaitTermination(2, TimeUnit.SECONDS);
        }
        catch (InterruptedException e)
        {
            Thread.currentThread()
                    .interrupt();
        }
        store.close();
        for (Crawl crawl : running.values())
        {
            crawl.outcome.complete(Outcome.DONE);
        }
        listeners.clear();
    }

    // The tick

    /** One round of background crawls; runs on the ticker every 10 seconds, and when asked for (the vault opened, a level used first). */
    void tick()
    {
        synchronized (tickLock)
        {
            if (closed)
            {
                return;
            }
            try
            {
                tickLocked(clock.instant());
            }
            catch (Throwable e)
            {
                warn("A metadata cache tick of " + pluginId + " failed", e);
            }
        }
    }

    private void tickLocked(Instant now)
    {
        List<String> listed = readConnectionIds();
        if (listed == null)
        {
            return;
        }
        Set<String> ids = new LinkedHashSet<>(listed);
        knownConnectionIds = List.copyOf(ids);
        removeMissing(ids, now);

        record Candidate(String connectionId, LevelRecord level)
        {
        }
        List<Candidate> candidates = new ArrayList<>();
        for (String connectionId : ids)
        {
            ConnectionState state = state(connectionId);
            state.missingSince = null;
            loadMeta(connectionId, state);
            checkFingerprint(connectionId, state);
            if (state.paused
                    || notResponding(connectionId))
            {
                continue;
            }
            List<LevelRecord> levels;
            try
            {
                levels = store.readLevels(connectionId);
            }
            catch (RuntimeException e)
            {
                warn("Reading the metadata levels of " + connectionId + " failed", e);
                continue;
            }
            LevelRecord root = levels.stream()
                    .filter(LevelRecord::root)
                    .findFirst()
                    .orElse(LevelRecord.empty(ROOT));
            if (due(root, now)
                    && crawlable(connectionId, state, root))
            {
                candidates.add(new Candidate(connectionId, root));
            }
            if (unhealthy(root))
            {
                continue;
            }
            for (LevelRecord level : levels)
            {
                if (!level.root()
                        && level.usageScore() > 0d
                        && due(level, now)
                        && crawlable(connectionId, state, level))
                {
                    candidates.add(new Candidate(connectionId, level));
                }
            }
        }
        // Roots first, then the longest overdue; never attempted counts as most overdue
        candidates.sort(Comparator.comparing((Candidate candidate) -> !candidate.level()
                .root())
                .thenComparing(candidate -> candidate.level()
                        .nextDueAt(), Comparator.nullsFirst(Comparator.naturalOrder())));
        for (Candidate candidate : candidates)
        {
            if (!backgroundSlots.tryAcquire())
            {
                break;
            }
            startCrawl(candidate.connectionId(), candidate.level()
                    .path(), true);
        }
    }

    private boolean crawlable(String connectionId, ConnectionState state, LevelRecord level)
    {
        String key = MetadataPaths.key(level.path());
        return !state.vaultLocked.contains(key)
                && !running.containsKey(new LevelId(connectionId, key));
    }

    private static boolean due(LevelRecord level, Instant now)
    {
        return level.nextDueAt() == null
                || !level.nextDueAt()
                        .isAfter(now);
    }

    /** Two root failures in a row: unhealthy until a root crawl succeeds. The root itself is still crawled when due, backed off. */
    private static boolean unhealthy(LevelRecord root)
    {
        return root.consecutiveFailures() >= UNHEALTHY_AFTER_ROOT_FAILURES;
    }

    /** Deletes the files of connections the crawler stopped listing 10 minutes ago; checked once a minute, the clock starting at this run's first check. */
    private void removeMissing(Set<String> ids, Instant now)
    {
        if (lastRemovalCheck != null
                && now.isBefore(lastRemovalCheck.plus(REMOVAL_CHECK_INTERVAL)))
        {
            return;
        }
        lastRemovalCheck = now;
        for (MetadataStore.Meta meta : store.listFiles())
        {
            String connectionId = meta.connectionId();
            if (connectionId == null
                    || ids.contains(connectionId))
            {
                continue;
            }
            ConnectionState state = state(connectionId);
            if (state.missingSince == null)
            {
                state.missingSince = now;
            }
            else if (!now.isBefore(state.missingSince.plus(REMOVAL_GRACE)))
            {
                logger.info("Deleting the metadata cache of " + pluginId + "/" + connectionId + ": the connection is gone");
                clearConnection(connectionId);
            }
        }
    }

    private void loadMeta(String connectionId, ConnectionState state)
    {
        if (state.metaLoaded)
        {
            return;
        }
        try
        {
            Optional<MetadataStore.Meta> meta = store.readMeta(connectionId);
            state.paused = meta.map(MetadataStore.Meta::paused)
                    .orElse(false);
            state.storedFingerprint = meta.map(MetadataStore.Meta::fingerprint)
                    .orElse(null);
            state.metaLoaded = true;
        }
        catch (RuntimeException e)
        {
            warn("Reading the metadata cache of " + connectionId + " failed", e);
        }
    }

    /** A fingerprint other than the stored one empties the connection's cache, keeping its pause. An unknown one (null, or an exception) changes nothing. */
    private void checkFingerprint(String connectionId, ConnectionState state)
    {
        String fingerprint = fingerprint(connectionId);
        String stored = state.storedFingerprint;
        if (fingerprint == null
                || stored == null
                || stored.equals(fingerprint))
        {
            return;
        }
        logger.info("The metadata cache of " + pluginId + "/" + connectionId + " is reset: the connection changed");
        state.storedFingerprint = null;
        state.vaultLocked.clear();
        store.reset(connectionId)
                .whenComplete((ignored, error) ->
                {
                    if (error != null)
                    {
                        warn("Resetting the metadata cache of " + connectionId + " failed", error);
                    }
                    notifyChange(connectionId, ROOT, true, null);
                });
    }

    // Crawls

    /**
     * Starts a crawl of a level, or joins the one running. A background crawl holds one of the policy's slots, taken by the tick; an explicit one takes none. The crawl's outcome completes once its
     * result is stored.
     */
    private CompletableFuture<Outcome> startCrawl(String connectionId, List<String> path, boolean background)
    {
        LevelId level = new LevelId(connectionId, MetadataPaths.key(path));
        Crawl crawl = new Crawl(level, path, clock.instant(), vaultOpenings.get());
        Crawl existing = running.putIfAbsent(level, crawl);
        if (existing != null)
        {
            if (background)
            {
                backgroundSlots.release();
            }
            // A crawl that timed out but whose thread runs on is not waited for: its result is discarded
            return existing.abandoned() ? CompletableFuture.completedFuture(Outcome.DONE)
                    : existing.outcome;
        }
        long generation = store.generation(connectionId);
        String fingerprint = fingerprint(connectionId);
        notifyChange(connectionId, path, false, MetadataLevelState.CRAWLING);
        try
        {
            crawl.task = crawlThreads.submit(() -> runCrawler(crawl));
        }
        catch (RejectedExecutionException e)
        {
            // Closed meanwhile
            running.remove(level, crawl);
            if (background)
            {
                backgroundSlots.release();
            }
            crawl.outcome.complete(Outcome.DONE);
            return crawl.outcome;
        }
        ScheduledFuture<?> timeout = watchdog.schedule(() -> timeOut(crawl), policy.crawlTimeout()
                .toMillis(), TimeUnit.MILLISECONDS);
        crawl.attempt.thenAcceptAsync(attempt ->
        {
            timeout.cancel(false);
            if (background)
            {
                backgroundSlots.release();
            }
            finish(crawl, attempt, generation, fingerprint);
        }, callbacks);
        return crawl.outcome;
    }

    private void runCrawler(Crawl crawl)
    {
        Thread thread = Thread.currentThread();
        ClassLoader previous = thread.getContextClassLoader();
        Attempt attempt;
        try
        {
            thread.setContextClassLoader(pluginLoader != null ? pluginLoader
                    : previous);
            List<MetadataNode> nodes = crawler.crawl(crawl.level.connectionId(), crawl.path);
            attempt = new Attempt(nodes, nodes == null ? new IllegalStateException("The crawler returned null instead of a list of nodes")
                    : null, false);
        }
        catch (Throwable e)
        {
            attempt = new Attempt(null, e, false);
        }
        finally
        {
            thread.setContextClassLoader(previous);
        }
        boolean over;
        synchronized (crawl)
        {
            over = crawl.threadEnded();
            if (!crawl.timedOut)
            {
                crawl.attempt.complete(attempt);
            }
        }
        // A pool thread starts its next task uninterrupted
        Thread.interrupted();
        if (over)
        {
            // A crawl that timed out, whose failure is stored: the level can be crawled again, and the connection responds again
            running.remove(crawl.level, crawl);
            notifyChange(crawl.level.connectionId(), crawl.path, false, null);
        }
    }

    private void timeOut(Crawl crawl)
    {
        synchronized (crawl)
        {
            if (crawl.threadEnded
                    || crawl.attempt.isDone())
            {
                return;
            }
            crawl.timedOut = true;
            crawl.timedOutAt = clock.instant();
            crawl.attempt.complete(new Attempt(null, null, true));
        }
        Future<?> task = crawl.task;
        if (task != null)
        {
            task.cancel(true);
        }
    }

    /** Stores a crawl's result or failure. Runs on a callback thread, never the crawl's or the store's. */
    private void finish(Crawl crawl, Attempt attempt, long generation, String fingerprint)
    {
        String connectionId = crawl.level.connectionId();
        List<String> path = crawl.path;
        Outcome outcome = Outcome.DONE;
        boolean nodesChanged = false;
        try
        {
            if (closed)
            {
                return;
            }
            ConnectionState state = state(connectionId);
            Instant now = clock.instant();
            LevelRecord current = store.readLevelRecord(connectionId, path)
                    .orElse(LevelRecord.empty(path));
            double score = MetadataSchedule.decay(current.usageScore(), current.lastUsedAt(), now);
            if (attempt.nodes() != null)
            {
                Instant nextDue = MetadataSchedule.nextDue(policy, connectionId, path.isEmpty(), score, 0, now);
                MetadataStore.PersistResult result = store.persistCrawl(connectionId, path, attempt.nodes(), generation, fingerprint, crawl.startedAt, nextDue, policy.maxNodesPerCrawl())
                        .join();
                if (result.applied())
                {
                    state.vaultLocked.remove(crawl.level.pathKey());
                    if (fingerprint != null)
                    {
                        state.storedFingerprint = fingerprint;
                    }
                }
                nodesChanged = result.changed();
                return;
            }
            SecuritySessionClosedException vaultLocked = attempt.timedOut() ? null
                    : vaultLocked(attempt.error());
            if (vaultLocked != null)
            {
                // Not a failure: crawled again once the vault opens. If it opened during the crawl, the next tick crawls it
                if (crawl.vaultOpening == vaultOpenings.get())
                {
                    state.vaultLocked.add(crawl.level.pathKey());
                }
                outcome = new Outcome(vaultLocked);
                return;
            }
            String message = attempt.timedOut() ? "Timed out after " + policy.crawlTimeout()
                    .toSeconds() + " s"
                    : ErrorMessages.buildFailureMessage(unwrap(attempt.error()));
            Instant nextDue = MetadataSchedule.nextDue(policy, connectionId, path.isEmpty(), score, current.consecutiveFailures() + 1, now);
            store.recordFailure(connectionId, path, message, generation, crawl.startedAt, nextDue)
                    .join();
        }
        catch (Throwable e)
        {
            if (!closed)
            {
                warn("Storing the crawl of " + describe(connectionId, path) + " failed", e);
            }
        }
        finally
        {
            // Over once stored and its thread ended: a crawl that timed out stays until then, so the level isn't crawled again meanwhile, and its late failure can't land on a newer
            // crawl's result
            if (crawl.stored())
            {
                running.remove(crawl.level, crawl);
            }
            notifyChange(connectionId, path, nodesChanged, null);
            crawl.outcome.complete(outcome);
        }
    }

    /** Whether no crawl is running or being stored, apart from timed-out ones whose threads run on; for tests. */
    boolean idle()
    {
        return running.values()
                .stream()
                .allMatch(Crawl::abandoned);
    }

    private Outcome awaitOutcome(CompletableFuture<Outcome> outcome)
    {
        try
        {
            return outcome.get(policy.crawlTimeout()
                    .plus(WAIT_MARGIN)
                    .toMillis(), TimeUnit.MILLISECONDS);
        }
        catch (InterruptedException e)
        {
            Thread.currentThread()
                    .interrupt();
            throw new IllegalStateException("Interrupted while waiting for a metadata crawl", e);
        }
        catch (ExecutionException | TimeoutException e)
        {
            // The stored level, with whatever status it has, is the answer
            return null;
        }
    }

    // Statuses and snapshots

    private MetadataSnapshot toSnapshot(String connectionId, MetadataStore.StoredLevel stored)
    {
        LevelRecord level = stored.level();
        LevelRecord root = level.root() ? level
                : store.readLevelRecord(connectionId, ROOT)
                        .orElse(LevelRecord.empty(ROOT));
        return new MetadataSnapshot(stored.nodes(), level.revision(), level.lastSuccessAt(), status(connectionId, level, root, clock.instant(), null));
    }

    /** The stored level, or empty nodes with the level's status when nothing was stored (a first crawl that failed). */
    private MetadataSnapshot storedOrEmpty(String connectionId, List<String> path, int depth)
    {
        Optional<MetadataStore.StoredLevel> stored = store.readLevel(connectionId, path, depth);
        if (stored.isPresent()
                && stored.get()
                        .level()
                        .lastSuccessAt() != null)
        {
            return toSnapshot(connectionId, stored.get());
        }
        return new MetadataSnapshot(List.of(), 0L, null, levelStatus(connectionId, path, null));
    }

    MetadataLevelStatus levelStatus(String connectionId, List<String> path, MetadataLevelState forced)
    {
        LevelRecord level = store.readLevelRecord(connectionId, path)
                .orElse(LevelRecord.empty(path));
        LevelRecord root = path.isEmpty() ? level
                : store.readLevelRecord(connectionId, ROOT)
                        .orElse(LevelRecord.empty(ROOT));
        return status(connectionId, level, root, clock.instant(), forced);
    }

    private MetadataLevelStatus status(String connectionId, LevelRecord level, LevelRecord root, Instant now, MetadataLevelState forced)
    {
        ConnectionState state = state(connectionId);
        String key = MetadataPaths.key(level.path());
        MetadataLevelState levelState;
        Crawl crawl = running.get(new LevelId(connectionId, key));
        if (forced != null)
        {
            levelState = forced;
        }
        else if (crawl != null
                && !crawl.abandoned())
        {
            levelState = MetadataLevelState.CRAWLING;
        }
        else if (state.paused)
        {
            levelState = MetadataLevelState.PAUSED;
        }
        else if (state.vaultLocked.contains(key))
        {
            levelState = MetadataLevelState.VAULT_LOCKED;
        }
        else if (!level.root()
                && unhealthy(root))
        {
            levelState = MetadataLevelState.UNHEALTHY;
        }
        else if (level.consecutiveFailures() > 0)
        {
            levelState = MetadataLevelState.FAILED;
        }
        else if (level.lastSuccessAt() == null
                || due(level, now))
        {
            levelState = MetadataLevelState.DUE;
        }
        else
        {
            levelState = MetadataLevelState.FRESH;
        }
        double usage = MetadataSchedule.decay(level.usageScore(), level.lastUsedAt(), now);
        MetadataCrawlOutcome lastCrawl = state.vaultLocked.contains(key) ? MetadataCrawlOutcome.VAULT_LOCKED
                : MetadataCacheService.storedOutcome(level);
        return new MetadataLevelStatus(connectionId, level.path(), levelState, lastCrawl, level.lastSuccessAt(), level.lastAttemptAt(), level.lastFailureAt(), level.nextDueAt(),
                level.consecutiveFailures(), usage, level.nodeCount(), level.truncated(), level.revision(), level.lastError());
    }

    // Changes

    /** Tells the listeners and the frontends, in order, on a callback thread; the status is read when the change is delivered. */
    private void notifyChange(String connectionId, List<String> path, boolean nodesChanged, MetadataLevelState forced)
    {
        if (closed)
        {
            return;
        }
        try
        {
            notifier.execute(() -> deliver(connectionId, path, nodesChanged, forced));
        }
        catch (RejectedExecutionException e)
        {
            // Shutting down
        }
    }

    private void deliver(String connectionId, List<String> path, boolean nodesChanged, MetadataLevelState forced)
    {
        if (closed)
        {
            return;
        }
        MetadataChange change;
        try
        {
            change = new MetadataChange(connectionId, path, nodesChanged, levelStatus(connectionId, path, forced));
        }
        catch (RuntimeException e)
        {
            if (!closed)
            {
                warn("Reading the status of " + describe(connectionId, path) + " failed", e);
            }
            return;
        }
        for (MetadataChangeListener listener : listeners)
        {
            try
            {
                withPluginLoader(() ->
                {
                    listener.changed(change);
                    return null;
                });
            }
            catch (Throwable e)
            {
                warn("A metadata change listener of " + pluginId + " failed", e);
            }
        }
        try
        {
            sink.accept(pluginId, change);
        }
        catch (RuntimeException e)
        {
            warn("Sending a metadata change of " + pluginId + " failed", e);
        }
    }

    // Helpers

    private void requestTick()
    {
        if (ticker == null
                || closed)
        {
            return;
        }
        try
        {
            ticker.execute(this::tick);
        }
        catch (RejectedExecutionException e)
        {
            // Closed meanwhile
        }
    }

    private ConnectionState state(String connectionId)
    {
        return connections.computeIfAbsent(connectionId, _ -> new ConnectionState());
    }

    /** The crawler's connection ids, without nulls and blanks; null when it threw or returned null, so nothing is taken for removed. */
    private List<String> readConnectionIds()
    {
        try
        {
            List<String> ids = withPluginLoader(crawler::connectionIds);
            if (ids == null)
            {
                warn("The metadata crawler of " + pluginId + " listed no connections (null)", new IllegalStateException("connectionIds() returned null"));
                return null;
            }
            return ids.stream()
                    .filter(id -> id != null
                            && !id.isBlank())
                    .distinct()
                    .toList();
        }
        catch (Throwable e)
        {
            warn("Listing the connections of " + pluginId + "'s metadata cache failed", e);
            return null;
        }
    }

    private String fingerprint(String connectionId)
    {
        try
        {
            return withPluginLoader(() -> crawler.connectionFingerprint(connectionId));
        }
        catch (Throwable e)
        {
            // Unknown: nothing is compared or stored
            return null;
        }
    }

    private <T> T withPluginLoader(Supplier<T> work)
    {
        Thread thread = Thread.currentThread();
        ClassLoader previous = thread.getContextClassLoader();
        if (pluginLoader != null)
        {
            thread.setContextClassLoader(pluginLoader);
        }
        try
        {
            return work.get();
        }
        finally
        {
            thread.setContextClassLoader(previous);
        }
    }

    /** The vault-locked exception anywhere in the cause chain: crawls arrive wrapped, and plugin code may wrap them further. */
    static SecuritySessionClosedException vaultLocked(Throwable error)
    {
        Throwable current = error;
        for (int depth = 0; current != null
                && depth < 32; depth++)
        {
            if (current instanceof SecuritySessionClosedException closedSession)
            {
                return closedSession;
            }
            current = current.getCause();
        }
        return null;
    }

    private static Throwable unwrap(Throwable error)
    {
        Throwable current = error;
        while ((current instanceof ExecutionException
                || current instanceof java.util.concurrent.CompletionException
                || current instanceof java.lang.reflect.InvocationTargetException)
                && current.getCause() != null)
        {
            current = current.getCause();
        }
        return current;
    }

    private String describe(String connectionId, List<String> path)
    {
        String connection = pluginId + "/" + connectionId;
        return path.isEmpty() ? connection
                : connection + " " + String.join(" / ", path);
    }

    private void warn(String message, Throwable error)
    {
        logger.warn(message + ": " + ErrorMessages.buildFailureMessage(unwrap(error)));
    }
}
