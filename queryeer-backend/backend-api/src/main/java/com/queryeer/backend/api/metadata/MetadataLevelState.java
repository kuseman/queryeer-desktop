package com.queryeer.backend.api.metadata;

/**
 * Where a level of a plugin's metadata cache stands, as {@link MetadataLevelStatus#state()} reports it. Serialized in lower camel case ({@code vaultLocked}).
 *
 * @since 0.26.0
 */
public enum MetadataLevelState
{
    /** Crawled, and not due yet. */
    FRESH("fresh"),
    /** Due for a crawl, or never crawled. */
    DUE("due"),
    /** A crawl is running. */
    CRAWLING("crawling"),
    /** The last crawl failed; the stored nodes are the ones from before. */
    FAILED("failed"),
    /** The crawl needs a secret, and the vault is locked; it is crawled once the vault opens. */
    VAULT_LOCKED("vaultLocked"),
    /** The connection's root failed twice in a row: no background crawls of it until the root's next attempt. */
    UNHEALTHY("unhealthy"),
    /** The connection is paused: no background crawls; an explicit refresh still runs. */
    PAUSED("paused");

    private final String jsonName;

    MetadataLevelState(String jsonName)
    {
        this.jsonName = jsonName;
    }

    /** The name used in JSON: {@code fresh}, {@code due}, {@code crawling}, {@code failed}, {@code vaultLocked}, {@code unhealthy} or {@code paused}. */
    public String jsonName()
    {
        return jsonName;
    }
}
