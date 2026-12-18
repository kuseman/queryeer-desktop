package com.queryeer.backend.contract.graph;

import java.util.List;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * A graph for the frontend's graph viewer, e.g. a query plan.
 *
 * @param properties properties of the whole document, e.g. a query plan's statement totals in a group with id {@code statement}; null when there are none. Since 0.28
 */
public record GraphDocument(String id, String title, String description, GraphLayoutOptions layout, List<GraphVertex> vertices, List<GraphEdge> edges,
        @JsonInclude(JsonInclude.Include.NON_NULL) List<GraphPropertyGroup> properties)
{
    /** A document without document properties, as before 0.28. */
    public GraphDocument(String id, String title, String description, GraphLayoutOptions layout, List<GraphVertex> vertices, List<GraphEdge> edges)
    {
        this(id, title, description, layout, vertices, edges, null);
    }
}
