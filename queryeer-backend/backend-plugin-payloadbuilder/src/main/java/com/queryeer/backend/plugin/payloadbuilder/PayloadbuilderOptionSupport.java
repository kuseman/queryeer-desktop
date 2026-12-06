package com.queryeer.backend.plugin.payloadbuilder;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import com.queryeer.backend.queryengine.sql.parser.SqlCompletionSlot;

import se.kuseman.payloadbuilder.api.QualifiedName;
import se.kuseman.payloadbuilder.api.catalog.Catalog;
import se.kuseman.payloadbuilder.api.catalog.Column;
import se.kuseman.payloadbuilder.api.catalog.DomainValue;
import se.kuseman.payloadbuilder.api.catalog.Option;
import se.kuseman.payloadbuilder.api.catalog.OptionInfo;
import se.kuseman.payloadbuilder.api.catalog.OptionScope;
import se.kuseman.payloadbuilder.api.catalog.TableFunctionInfo;
import se.kuseman.payloadbuilder.api.catalog.ValueDomain;
import se.kuseman.payloadbuilder.api.execution.IExecutionContext;
import se.kuseman.payloadbuilder.api.execution.UTF8String;
import se.kuseman.payloadbuilder.api.expression.IExpression;
import se.kuseman.payloadbuilder.api.expression.IExpressionFactory;

/** Completion and hover of table source options ({@code WITH (...)}) from the Payloadbuilder option declarations. */
final class PayloadbuilderOptionSupport
{
    static final String KIND_OPTION = "option";
    static final String KIND_VALUE = "value";

    private PayloadbuilderOptionSupport()
    {
    }

    /** The options declared for provided slot by provided catalog, in the slot's scope. */
    static List<OptionInfo> options(Catalog catalog, String catalogAlias, IExecutionContext context, SqlCompletionSlot.TableOption slot)
    {
        List<Option> written = toOptions(context.getExpressionFactory(), slot.writtenOptions());
        OptionScope scope = toScope(slot.scope());
        List<OptionInfo> declared = new ArrayList<>();
        SqlCompletionSlot.Target target = slot.target();
        try
        {
            if (target.function())
            {
                TableFunctionInfo function = catalog.getTableFunction(target.name()
                        .toLowerCase(Locale.ROOT));
                if (function == null)
                {
                    return List.of();
                }
                declared.addAll(function.getOptions(context, catalogAlias, List.of(), written));
            }
            else
            {
                declared.addAll(catalog.getTableOptions(context, catalogAlias, toTableName(target), written));
            }
        }
        catch (RuntimeException e)
        {
            // A catalog that fails to tell its options gets none completed
            return List.of();
        }
        if (scope == OptionScope.READ)
        {
            // Handled by the planner for every table source
            declared.add(OptionInfo.FORCE_NO_INDEX);
        }
        Set<String> seen = new HashSet<>();
        return declared.stream()
                .filter(o -> o.getScopes()
                        .contains(scope))
                .filter(o -> seen.add(o.getName()
                        .toDotDelimited()
                        .toLowerCase(Locale.ROOT)))
                .toList();
    }

    /** The PLB table name of a target. A temporary table {@code #temp} is {@code [#, temp]}. */
    static QualifiedName toTableName(SqlCompletionSlot.Target target)
    {
        List<String> parts = new ArrayList<>(target.parts());
        if (!parts.isEmpty()
                && parts.get(0)
                        .startsWith("#")
                && parts.get(0)
                        .length() > 1)
        {
            parts.set(0, parts.get(0)
                    .substring(1));
            parts.add(0, "#");
        }
        return new QualifiedName(parts);
    }

    /** True if provided target is a temporary table. */
    static boolean isTemporaryTable(SqlCompletionSlot.Target target)
    {
        return target.catalogAlias() == null
                && !target.function()
                && !target.parts()
                        .isEmpty()
                && target.parts()
                        .get(0)
                        .startsWith("#");
    }

    /** Completion items of option names. Options already written are left out, unless they are patterns. */
    static List<Map<String, Object>> nameItems(List<OptionInfo> options, SqlCompletionSlot.TableOption slot, String source)
    {
        Set<String> written = new HashSet<>();
        slot.writtenOptions()
                .forEach(o -> written.add(o.name()
                        .toLowerCase(Locale.ROOT)));
        List<Map<String, Object>> result = new ArrayList<>();
        int index = 0;
        for (OptionInfo option : options)
        {
            String name = option.getName()
                    .toDotDelimited();
            if (!option.isPattern()
                    && written.contains(name.toLowerCase(Locale.ROOT)))
            {
                continue;
            }
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("label", name);
            item.put("kind", KIND_OPTION);
            item.put("detail", detail(option));
            item.put("documentation", markdown(option));
            item.put("documentationFormat", "markdown");
            if (option.isPattern())
            {
                item.put("insertText", snippet(option));
                item.put("insertTextFormat", "snippet");
            }
            else
            {
                item.put("insertText", name + " = ");
                item.put("insertTextFormat", "plain");
            }
            // Keep the declaration order
            item.put("sortText", String.format("0_%03d", index++));
            item.put("source", source);
            result.add(item);
        }
        return result;
    }

    /** Completion items of the known values of the option in the slot. */
    static List<Map<String, Object>> valueItems(List<OptionInfo> options, SqlCompletionSlot.TableOption slot, String source)
    {
        OptionInfo option = find(options, slot.optionName());
        if (option == null)
        {
            return List.of();
        }
        ValueDomain domain = option.getDomain();
        boolean string = domain.getType()
                .getType() == Column.Type.String;
        List<Map<String, Object>> result = new ArrayList<>();
        int index = 0;
        for (DomainValue value : domain.getValues())
        {
            String insertText;
            if (slot.insideString())
            {
                insertText = value.getValue()
                        .replace("'", "''");
            }
            else
            {
                insertText = string ? "'" + value.getValue()
                        .replace("'", "''") + "'"
                        : value.getValue();
            }
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("label", value.getValue());
            item.put("kind", KIND_VALUE);
            item.put("detail", option.getName()
                    .toDotDelimited() + " value");
            if (!value.getDescription()
                    .isBlank())
            {
                item.put("documentation", value.getDescription());
                item.put("documentationFormat", "markdown");
            }
            item.put("insertText", insertText);
            item.put("insertTextFormat", "plain");
            item.put("sortText", String.format("0_%03d", index++));
            item.put("source", source);
            result.add(item);
        }
        // Boolean options get true/false
        if (result.isEmpty()
                && domain.getType()
                        .getType() == Column.Type.Boolean
                && !slot.insideString())
        {
            for (String value : List.of("true", "false"))
            {
                result.add(Map.of("label", value, "kind", KIND_VALUE, "detail", option.getName()
                        .toDotDelimited() + " value", "insertText", value, "insertTextFormat", "plain", "sortText", "0_" + value, "source", source));
            }
        }
        return result;
    }

    /** Returns the option matching provided name (placeholders match any part), or null. */
    static OptionInfo find(List<OptionInfo> options, String name)
    {
        if (name == null)
        {
            return null;
        }
        QualifiedName qname = QualifiedName.of(name.split("\\."));
        OptionInfo pattern = null;
        for (OptionInfo option : options)
        {
            if (option.matches(qname))
            {
                if (!option.isPattern())
                {
                    return option;
                }
                if (pattern == null)
                {
                    pattern = option;
                }
            }
        }
        return pattern;
    }

    /** Markdown of an option, for hover and completion documentation. */
    static String markdown(OptionInfo option)
    {
        StringBuilder sb = new StringBuilder();
        sb.append("**")
                .append(option.getName()
                        .toDotDelimited())
                .append("** `")
                .append(typeName(option.getDomain()))
                .append('`');
        if (option.getDefaultValue() != null)
        {
            sb.append(" — default `")
                    .append(option.getDefaultValue())
                    .append('`');
        }
        sb.append(System.lineSeparator())
                .append(System.lineSeparator());
        if (!option.getDescription()
                .isBlank())
        {
            sb.append(option.getDescription())
                    .append(System.lineSeparator())
                    .append(System.lineSeparator());
        }
        ValueDomain domain = option.getDomain();
        if (!domain.getValues()
                .isEmpty())
        {
            sb.append(domain.isClosed() ? "Values:"
                    : "Common values:")
                    .append(System.lineSeparator());
            for (DomainValue value : domain.getValues())
            {
                sb.append("- `")
                        .append(value.getValue())
                        .append('`');
                if (!value.getDescription()
                        .isBlank())
                {
                    sb.append(' ')
                            .append(value.getDescription());
                }
                sb.append(System.lineSeparator());
            }
            sb.append(System.lineSeparator());
        }
        if (!domain.getDescription()
                .isBlank())
        {
            sb.append("Value: ")
                    .append(domain.getDescription());
        }
        return sb.toString()
                .strip();
    }

    private static String detail(OptionInfo option)
    {
        String detail = typeName(option.getDomain()) + " option";
        return option.getDefaultValue() == null ? detail
                : detail + ", default " + option.getDefaultValue();
    }

    private static String typeName(ValueDomain domain)
    {
        String type = domain.getType()
                .toString();
        return domain.isClosed() ? "enum " + type
                : type;
    }

    private static String snippet(OptionInfo option)
    {
        StringBuilder sb = new StringBuilder();
        int placeholder = 1;
        for (String part : option.getName()
                .getParts())
        {
            if (!sb.isEmpty())
            {
                sb.append('.');
            }
            if (OptionInfo.isPlaceholder(part))
            {
                sb.append("\"${")
                        .append(placeholder++)
                        .append(':')
                        .append(part, 1, part.length() - 1)
                        .append("}\"");
            }
            else
            {
                sb.append(part);
            }
        }
        return sb.append(" = $0")
                .toString();
    }

    private static OptionScope toScope(SqlCompletionSlot.OptionScope scope)
    {
        return switch (scope)
        {
            case READ -> OptionScope.READ;
            case INSERT -> OptionScope.INSERT;
            case SELECT_INTO -> OptionScope.SELECT_INTO;
        };
    }

    /** Literal options written in the editor as PLB options. */
    static List<Option> toOptions(IExpressionFactory factory, List<SqlCompletionSlot.WrittenOption> written)
    {
        List<Option> result = new ArrayList<>(written.size());
        for (SqlCompletionSlot.WrittenOption option : written)
        {
            IExpression expression = switch (option.type())
            {
                case STRING -> factory.createStringExpression(UTF8String.from(option.value()));
                case BOOLEAN -> factory.createBooleanExpression(Boolean.parseBoolean(option.value()));
                case NUMBER -> number(factory, option.value());
                case NULL -> null;
            };
            if (expression != null)
            {
                result.add(new Option(QualifiedName.of(option.name()
                        .split("\\.")), expression));
            }
        }
        return result;
    }

    private static IExpression number(IExpressionFactory factory, String value)
    {
        try
        {
            if (value.contains("."))
            {
                return factory.createDoubleExpression(Double.parseDouble(value));
            }
            long l = Long.parseLong(value);
            return l >= Integer.MIN_VALUE
                    && l <= Integer.MAX_VALUE ? factory.createIntegerExpression((int) l)
                            : factory.createLongExpression(l);
        }
        catch (NumberFormatException e)
        {
            return null;
        }
    }
}
