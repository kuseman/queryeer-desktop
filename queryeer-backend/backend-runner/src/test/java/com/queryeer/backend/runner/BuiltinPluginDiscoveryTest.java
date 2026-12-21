package com.queryeer.backend.runner;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.queryeer.backend.core.BackendPlatformServices;
import com.queryeer.backend.core.security.SecuritySession;

class BuiltinPluginDiscoveryTest
{
    @TempDir
    Path tempDir;

    @Test
    void discoversBuiltinPluginsFromManifestDirectory() throws IOException
    {
        Path builtinsDir = tempDir.resolve("plugins")
                .resolve("builtin");
        Path pluginDir = builtinsDir.resolve("queryengine.jdbc");
        Files.createDirectories(pluginDir);
        Files.writeString(pluginDir.resolve("plugin.json"), """
                {
                  "schemaVersion": 1,
                  "id": "queryengine.jdbc",
                  "name": "JDBC Query Engine",
                  "version": "0.1.0",
                  "backend": {
                    "entrypointClass": "com.queryeer.backend.runner.PluginFactoryTest$TestEntrypointPlugin"
                  },
                  "dependencies": [],
                  "providesCapabilities": ["queryengine.jdbc.connection"],
                  "requiredCapabilities": []
                }
                """, StandardCharsets.UTF_8);

        PluginClassLoaderFactory classLoaderFactory = new PluginClassLoaderFactory(new SharedClassLoader(List.of(), getClass().getClassLoader()));
        BackendPlatformServices platformServices = BackendPlatformServices.fileBased(Map.of(), new SecuritySession());
        PluginDiscoveryService discoveryService = new PluginDiscoveryService(platformServices, classLoaderFactory);
        BuiltinPluginDiscovery discovery = new BuiltinPluginDiscovery(discoveryService, builtinsDir);

        List<DiscoveredPlugin> discovered = discovery.discover();

        Assertions.assertEquals(List.of("queryengine.jdbc"), discovered.stream()
                .map(item -> item.manifest()
                        .id())
                .toList());
    }

    @Test
    void noBuiltinPluginsIsAnEmptyList() throws IOException
    {
        // Core has no built-in backend plugins since the engines moved to the plugins repository; an empty or missing folder isn't an error
        PluginClassLoaderFactory classLoaderFactory = new PluginClassLoaderFactory(new SharedClassLoader(List.of(), getClass().getClassLoader()));
        PluginDiscoveryService discoveryService = new PluginDiscoveryService(BackendPlatformServices.fileBased(Map.of(), new SecuritySession()), classLoaderFactory);
        Path emptyDir = Files.createDirectories(tempDir.resolve("empty"));

        Assertions.assertEquals(List.of(), new BuiltinPluginDiscovery(discoveryService, emptyDir).discover());
        Assertions.assertEquals(List.of(), new BuiltinPluginDiscovery(discoveryService, tempDir.resolve("missing")).discover());
    }

    @Test
    void aBuiltinPluginThatCantBeLoadedStopsDiscovery() throws IOException
    {
        // Unlike an installed plugin, a broken built-in is a broken installation
        Path builtinsDir = tempDir.resolve("plugins")
                .resolve("builtin");
        Path pluginDir = builtinsDir.resolve("queryengine.jdbc");
        Files.createDirectories(pluginDir);
        Files.writeString(pluginDir.resolve("plugin.json"), "{ not json", StandardCharsets.UTF_8);

        PluginClassLoaderFactory classLoaderFactory = new PluginClassLoaderFactory(new SharedClassLoader(List.of(), getClass().getClassLoader()));
        PluginDiscoveryService discoveryService = new PluginDiscoveryService(BackendPlatformServices.fileBased(Map.of(), new SecuritySession()), classLoaderFactory);

        PluginDiscoveryException error = Assertions.assertThrows(PluginDiscoveryException.class, () -> new BuiltinPluginDiscovery(discoveryService, builtinsDir).discover());
        Assertions.assertTrue(error.getMessage()
                .contains("Built-in plugin queryengine.jdbc could not be loaded"));
    }
}
