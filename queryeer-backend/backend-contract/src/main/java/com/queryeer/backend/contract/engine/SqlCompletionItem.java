package com.queryeer.backend.contract.engine;

import java.util.List;
import java.util.Map;

/**
 * A {@code sql.complete} item. {@code documentationFormat} is {@code plain} (default) or {@code markdown} (since 0.27.0). {@code kind} includes {@code option} (a table source option) and
 * {@code value} (an option value or a value compared with a column) since 0.27.0.
 */
public record SqlCompletionItem(String label, String kind, String detail, String documentation, String documentationFormat, String sortText, String filterText, String insertText,
        String insertTextFormat, List<String> commitCharacters, Map<String, Integer> replaceRange, String source)
{
}
