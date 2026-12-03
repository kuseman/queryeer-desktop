package com.queryeer.backend.runner;

import java.net.URLClassLoader;
import java.nio.file.Path;
import java.util.Optional;

import com.queryeer.backend.api.PluginHostServices;
import com.queryeer.backend.core.SemVer;

final class ManifestBackendPluginResolver implements BackendPluginResolver
{
    private static final String SNAPSHOT = "-SNAPSHOT";

    private final PluginClassLoaderFactory classLoaderFactory;
    private final PluginFactory pluginFactory;
    private final PluginHostServices hostServices;
    private final String backendVersion;

    /**
     * @param backendVersion Queryeer's version, which {@code backend.apiVersion} is checked against; null when unknown, and then nothing is checked
     */
    ManifestBackendPluginResolver(PluginClassLoaderFactory classLoaderFactory, PluginFactory pluginFactory, PluginHostServices hostServices, String backendVersion)
    {
        this.classLoaderFactory = classLoaderFactory;
        this.pluginFactory = pluginFactory;
        this.hostServices = hostServices;
        this.backendVersion = backendVersion;
    }

    @Override
    public Optional<DiscoveredPlugin> resolve(PluginManifest manifest, Path source)
    {
        if (manifest.backend() == null)
        {
            return Optional.empty();
        }
        String javaProblem = javaVersionProblem(manifest.backend()
                .minJavaVersion(),
                Runtime.version()
                        .feature());
        if (javaProblem != null)
        {
            throw new PluginDiscoveryException(javaProblem);
        }
        String apiProblem = apiVersionProblem(manifest.backend()
                .apiVersion(), backendVersion);
        if (apiProblem != null)
        {
            // Only a release enforces it, as the app does for frontend.apiVersion: a development build of the next version may run plugins built for it before their ranges are right
            if (!backendVersion.endsWith(SNAPSHOT))
            {
                throw new PluginDiscoveryException(apiProblem);
            }
            hostServices.logger()
                    .warn("Plugin " + manifest.id() + ": " + apiProblem + "; a development build doesn't enforce it");
        }

        URLClassLoader classLoader = classLoaderFactory.createClassLoader(source, manifest);
        // Created at activation, after every kept plugin has published its exports (see PluginManifestBackedPlugin)
        return Optional
                .of(new DiscoveredPlugin(manifest, new PluginManifestBackedPlugin(manifest, () -> pluginFactory.instantiate(manifest, classLoader, source, hostServices)), source, true, classLoader));
    }

    /**
     * Why a backend can't run on this Queryeer, or null when it can, or when either version is unknown. {@code apiVersion} is {@code backend.apiVersion}, a range on Queryeer's version in npm syntax,
     * as {@code frontend.apiVersion} is; a {@code -SNAPSHOT} counts as the release it becomes.
     */
    static String apiVersionProblem(String apiVersion, String backendVersion)
    {
        if (apiVersion == null
                || apiVersion.isBlank()
                || backendVersion == null)
        {
            return null;
        }
        try
        {
            return SemVer.satisfies(backendVersion, apiVersion) ? null
                    : "Needs Queryeer " + apiVersion.strip() + ", but this is " + backendVersion;
        }
        catch (IllegalArgumentException e)
        {
            return "Cannot check backend.apiVersion '" + apiVersion + "': " + e.getMessage();
        }
    }

    /**
     * Why a backend can't run on this Java, or null when it can. {@code minJavaVersion} is a feature version ({@code "25"}); a plugin built for a newer Java would fail when its classes load, with an
     * error that doesn't say why.
     */
    static String javaVersionProblem(String minJavaVersion, int runningFeatureVersion)
    {
        if (minJavaVersion == null
                || minJavaVersion.isBlank())
        {
            return null;
        }
        int required;
        try
        {
            required = Integer.parseInt(minJavaVersion.strip());
        }
        catch (NumberFormatException e)
        {
            return "backend.minJavaVersion must be a Java version such as \"25\", not \"" + minJavaVersion + "\"";
        }
        return required > runningFeatureVersion ? "Needs Java " + required + ", but Queryeer's backend runs on Java " + runningFeatureVersion
                : null;
    }
}
