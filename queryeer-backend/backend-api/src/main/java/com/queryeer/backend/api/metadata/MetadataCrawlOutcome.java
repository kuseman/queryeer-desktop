package com.queryeer.backend.api.metadata;

/**
 * How a level's own last crawl went, as {@link MetadataLevelStatus#lastCrawl()} reports it, whatever the connection's {@link MetadataLevelState state} (a paused connection or an unhealthy root
 * outranks the level's outcome there). Serialized in lower camel case ({@code vaultLocked}).
 *
 * @since 0.26.0
 */
public enum MetadataCrawlOutcome
{
    /** Never crawled. */
    NONE("none"),
    /** The last crawl stored its nodes. */
    SUCCEEDED("succeeded"),
    /** The last crawl failed ({@link MetadataLevelStatus#lastError()} says why); the stored nodes are the ones from before. */
    FAILED("failed"),
    /** The last crawl needed a secret, and the vault is locked; not a failure: it is crawled once the vault opens. */
    VAULT_LOCKED("vaultLocked");

    private final String jsonName;

    MetadataCrawlOutcome(String jsonName)
    {
        this.jsonName = jsonName;
    }

    /** The name used in JSON: {@code none}, {@code succeeded}, {@code failed} or {@code vaultLocked}. */
    public String jsonName()
    {
        return jsonName;
    }
}
