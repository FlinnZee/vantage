from datetime import datetime, timezone

import pytest
from conftest import ent

from engine.registry import Ctx, SourceError
from engine.settings import Settings
from engine.transforms.local import (
    decode_snowflake,
    discord_id,
    name_permutations,
    permutations,
)

CTX = Ctx(net=None, dns=None, settings=Settings())  # type: ignore[arg-type]


def test_snowflake_from_discord_docs():
    flake = decode_snowflake("175928847299117063")
    assert flake.created == datetime(2016, 4, 30, 11, 18, 25, 796000, tzinfo=timezone.utc)
    assert (flake.worker, flake.process, flake.increment) == (1, 0, 7)


def test_snowflake_rejects_non_ids():
    for bad in ("1234", "abc", "1" * 21):
        with pytest.raises(SourceError):
            decode_snowflake(bad)
    with pytest.raises(SourceError, match="future"):
        decode_snowflake(str((3 * 10**12) << 22))
    with pytest.raises(SourceError):
        decode_snowflake(str(1 << 64))


async def test_discord_transform_reports_creation_time():
    result = await discord_id(ent("discord", "175928847299117063"), CTX)
    (note,) = result.entities
    assert note.id == "discord:175928847299117063"
    assert note.times[0].label == "Account created" and note.times[0].at == "2016-04-30T11:18:25Z"
    assert note.url == "https://discord.com/users/175928847299117063"


def test_name_permutations():
    got = permutations("Mira Lind")
    assert got[:5] == ["miralind", "mira.lind", "mira_lind", "mlind", "miral"]
    assert 6 <= len(got) <= 10 and len(set(got)) == len(got)
    assert "josealvarez" in permutations("José Álvarez")
    assert "miraqlind" in permutations("Mira Q Lind")
    assert permutations("Madonna") == []
    assert permutations("李 小龍") == []


async def test_permutations_are_unverified_guesses():
    result = await name_permutations(ent("name", "Daniel Hart"), CTX)
    assert result.entities and all(e.type == "username" and e.confidence == "unverified" for e in result.entities)
    assert all(edge.label == "name variant" for edge in result.edges)
    person = ent("person", "https://github.com/daniel", label="Daniel Hart")
    assert (await name_permutations(person, CTX)).entities[0].value == "danielhart"
