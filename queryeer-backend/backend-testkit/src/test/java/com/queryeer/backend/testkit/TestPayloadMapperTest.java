package com.queryeer.backend.testkit;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

class TestPayloadMapperTest
{
    record Settings(String name, int port)
    {
    }

    @Test
    void mapsLikeQueryeer()
    {
        TestPayloadMapper mapper = new TestPayloadMapper();

        // Unknown properties are ignored, a null primitive is its default
        Settings settings = mapper.convert(Map.of("name", "db", "extra", true), Settings.class);
        Assertions.assertEquals(new Settings("db", 0), settings);
        Assertions.assertEquals(List.of(new Settings("a", 1)), mapper.convertToList(Map.of("name", "a", "port", 1), Settings.class));
        Assertions.assertEquals(List.of(), mapper.convertToList(null, Settings.class));
        Assertions.assertNull(mapper.parseJson(" ", Settings.class));
        Assertions.assertEquals(new Settings("x", 2), mapper.parseJson(mapper.writeJson(new Settings("x", 2)), Settings.class));
    }

    @Test
    void reportsAValueItCannotConvert()
    {
        Assertions.assertThrows(IllegalArgumentException.class, () -> new TestPayloadMapper().convert(Map.of("port", "not a number"), Settings.class));
    }
}
