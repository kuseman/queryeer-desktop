package com.queryeer.backend.core;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import com.queryeer.backend.api.BackendPlugin;
import com.queryeer.backend.api.BackendPluginContext;
import com.queryeer.backend.api.LoggerService;
import com.queryeer.backend.api.metadata.MetadataCacheRegistry;
import com.queryeer.backend.core.metadata.MetadataCacheService;

public final class PluginRuntime
{
    /** Frames of these packages throw on behalf of their caller (e.g. {@code Objects.requireNonNull}). */
    private static final Pattern JDK_PACKAGES = Pattern.compile("(java|javax|jdk|sun|com\\.sun)\\.");

    private final List<BackendPlugin> plugins = new ArrayList<>();
    private final List<BackendPlugin> activated = new ArrayList<>();
    private final Map<String, PluginRuntimeStatus> statusByPluginId = new LinkedHashMap<>();
    private Map<String, String> warnings = Map.of();
    /** Where failures are logged with their stack trace; the activation context's, so deactivation failures are logged too. */
    private volatile LoggerService logger;
    private final PluginActionService actions = new PluginActionService();
    /** Null without metadata caches (tests): a plugin's {@code metadataCache()} then throws. */
    private final MetadataCacheService metadataCaches;

    public PluginRuntime()
    {
        this(null);
    }

    public PluginRuntime(MetadataCacheService metadataCaches)
    {
        this.metadataCaches = metadataCaches;
    }

    /** The backend actions plugins registered while they activated ({@code plugin.invoke}). */
    public PluginActionService actions()
    {
        return actions;
    }

    public void register(BackendPlugin plugin)
    {
        plugins.add(plugin);
        statusByPluginId.put(plugin.descriptor()
                .id(),
                new PluginRuntimeStatus(plugin.descriptor()
                        .id(), PluginRuntimeState.LOADED, "Registered"));
    }

    public List<BackendPlugin> plugins()
    {
        return Collections.unmodifiableList(plugins);
    }

    public void activateAll(BackendPluginContext context) throws Exception
    {
        activateAll(context, PluginValidation.planActivation(plugins));
    }

    /** Activates by a plan made beforehand from {@link #plugins()}, so the caller can prepare for it first (e.g. which exports each plugin sees). */
    public void activateAll(BackendPluginContext context, PluginValidationPlan plan) throws Exception
    {
        warnings = Map.copyOf(plan.warnings());
        logger = context.logger();
        Set<String> activatedIds = new HashSet<>();

        for (Map.Entry<String, PluginRuntimeState> entry : plan.preActivationStates()
                .entrySet())
        {
            String reason = plan.skipReasons()
                    .getOrDefault(entry.getKey(), "Ready for activation");
            statusByPluginId.put(entry.getKey(), new PluginRuntimeStatus(entry.getKey(), entry.getValue(), reason));
        }

        for (BackendPlugin plugin : plan.activationOrder())
        {
            String pluginId = plugin.descriptor()
                    .id();
            try
            {
                Set<String> dependencies = new HashSet<>(plugin.descriptor()
                        .dependencies());
                dependencies.addAll(plan.activeOptionalDependencies()
                        .getOrDefault(pluginId, Set.of()));
                // A dependency counts as active only once it activated: a failed one doesn't
                dependencies.retainAll(activatedIds);
                MetadataCacheRegistry metadataCache = metadataCaches == null ? null
                        : metadataCaches.forPlugin(pluginId, plugin.getClass()
                                .getClassLoader(), actions.forCore(pluginId));
                PluginScopedContext scopedContext = new PluginScopedContext(context, Set.copyOf(dependencies), actions.forPlugin(pluginId), metadataCache);
                List<String> activationErrors;
                try
                {
                    plugin.activate(scopedContext, plugin.descriptor());
                }
                finally
                {
                    activationErrors = scopedContext.activationErrors()
                            .close();
                }
                activated.add(plugin);
                activatedIds.add(pluginId);
                statusByPluginId.put(pluginId, new PluginRuntimeStatus(pluginId, PluginRuntimeState.ACTIVATED, activatedMessage(activationErrors, warnings.get(pluginId))));
            }
            catch (Throwable t)
            {
                // Nothing of a plugin that failed stays callable or crawls
                actions.removePlugin(pluginId);
                closeMetadataCache(pluginId);
                // A plugin loaded despite a version mismatch most likely failed because of it
                String warning = warnings.get(pluginId);
                String message = failureMessage(t);
                statusByPluginId.put(pluginId, new PluginRuntimeStatus(pluginId, PluginRuntimeState.FAILED, warning == null ? message
                        : message + ". " + warning));
                logFailure("Plugin " + pluginId + " failed to activate", t);
            }
        }
    }

    public void deactivateAll() throws Exception
    {
        List<BackendPlugin> copy = new ArrayList<>(activated);
        Collections.reverse(copy);
        for (BackendPlugin plugin : copy)
        {
            String pluginId = plugin.descriptor()
                    .id();
            try
            {
                actions.removePlugin(pluginId);
                // Before the plugin's deactivate, so a crawler may use the clients the plugin closes there
                closeMetadataCache(pluginId);
                plugin.deactivate();
                statusByPluginId.put(pluginId, new PluginRuntimeStatus(pluginId, PluginRuntimeState.DEACTIVATED, "Deactivated"));
            }
            catch (Throwable t)
            {
                statusByPluginId.put(pluginId, new PluginRuntimeStatus(pluginId, PluginRuntimeState.FAILED, failureMessage(t)));
                logFailure("Plugin " + pluginId + " failed to deactivate", t);
            }
        }
        activated.clear();
    }

    /**
     * The error's message; for one without (a NullPointerException), its class and where it was thrown, so the status says more than "java.lang.NullPointerException". Where: the first frame outside
     * the JDK, since e.g. {@code Objects.requireNonNull} throws on behalf of its caller.
     */
    static String failureMessage(Throwable error)
    {
        if (error.getMessage() != null)
        {
            return error.getMessage();
        }
        StackTraceElement[] stack = error.getStackTrace();
        if (stack.length == 0)
        {
            return error.toString();
        }
        StackTraceElement where = Arrays.stream(stack)
                .filter(frame -> !JDK_PACKAGES.matcher(frame.getClassName())
                        .lookingAt())
                .findFirst()
                .orElse(stack[0]);
        return error + " at " + where;
    }

    /** The whole stack trace to the Console (the status only has room for the message); never fails the activation of the plugins after it. */
    private void logFailure(String message, Throwable error)
    {
        LoggerService current = logger;
        if (current == null)
        {
            return;
        }
        try
        {
            current.error(message, error);
        }
        catch (RuntimeException e)
        {
            // Nowhere else to report it
        }
    }

    private void closeMetadataCache(String pluginId)
    {
        if (metadataCaches != null)
        {
            metadataCaches.closePlugin(pluginId);
        }
    }

    /** "Activated", with what the plugin logged as errors while activating (e.g. a skipped optional feature) and the plan's warning. */
    private static String activatedMessage(List<String> activationErrors, String warning)
    {
        StringBuilder message = new StringBuilder("Activated");
        if (activationErrors.size() == 1)
        {
            message.append(", with an error: ")
                    .append(activationErrors.get(0));
        }
        else if (activationErrors.size() > 1)
        {
            message.append(", with ")
                    .append(activationErrors.size())
                    .append(" errors, the first: ")
                    .append(activationErrors.get(0));
        }
        if (warning != null)
        {
            message.append(". ")
                    .append(warning);
        }
        return message.toString();
    }

    public List<PluginRuntimeStatus> statuses()
    {
        return Collections.unmodifiableList(new ArrayList<>(statusByPluginId.values()));
    }

    /** Problems found before activation that didn't stop a plugin, by plugin id (see {@link PluginValidationPlan#warnings()}). */
    public Map<String, String> warnings()
    {
        return warnings;
    }

    public List<String> activatedPluginIds()
    {
        return activated.stream()
                .map(plugin -> plugin.descriptor()
                        .id())
                .toList();
    }
}
