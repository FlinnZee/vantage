import json

import pytest

from engine.settings import Settings, SettingsError, SettingsStore, apply_patch

KNOWN = ["footprint", "github", "dns"]


@pytest.mark.parametrize(
    "patch",
    [
        {"proxy": "ftp://proxy:21"},
        {"proxy": "http://proxy/path"},
        {"proxy": "socks5://"},
        {"proxy": "http://pro xy:8080"},
        {"proxy": 5},
        {"timeout": 2},
        {"timeout": 61},
        {"timeout": True},
        {"timeout": "10"},
        {"concurrency": 0},
        {"concurrency": 65},
        {"concurrency": 1.5},
        {"max_entities": 49},
        {"max_entities": 2001},
        {"user_agent": ""},
        {"user_agent": "a" * 301},
        {"user_agent": "ok\r\nX-Evil: 1"},
        {"disabled_sources": ["nope"]},
        {"disabled_sources": "footprint"},
        {"surprise": 1},
    ],
)
def test_invalid_patches_are_rejected(patch):
    with pytest.raises(SettingsError):
        apply_patch(Settings(), patch, KNOWN)


def test_valid_patch_merges():
    s = apply_patch(
        Settings(),
        {
            "proxy": "socks5h://127.0.0.1:9050",
            "timeout": 3,
            "concurrency": 64,
            "max_entities": 50,
            "user_agent": "Vantage test",
            "disabled_sources": ["github", "github"],
        },
        KNOWN,
    )
    assert s.proxy == "socks5h://127.0.0.1:9050"
    assert s.timeout == 3.0 and s.concurrency == 64 and s.max_entities == 50
    assert s.disabled_sources == ("github",)
    assert apply_patch(s, {"proxy": None}, KNOWN).proxy is None
    assert apply_patch(s, {"proxy": "  "}, KNOWN).proxy is None


def test_defaults_match_contract():
    d = Settings().to_dict()
    assert set(d) == {"proxy", "user_agent", "timeout", "concurrency", "disabled_sources", "max_entities"}
    assert d["concurrency"] == 16 and d["proxy"] is None and d["disabled_sources"] == []


def test_store_persists_and_reloads(tmp_path):
    data_dir = tmp_path / "nested" / "dir"
    store = SettingsStore(data_dir, KNOWN)
    store.update({"timeout": 20, "disabled_sources": ["dns"]})
    saved = json.loads((data_dir / "settings.json").read_text())
    assert saved["timeout"] == 20 and saved["disabled_sources"] == ["dns"]
    again = SettingsStore(data_dir, KNOWN)
    assert again.current.timeout == 20 and again.current.disabled_sources == ("dns",)


def test_store_survives_bad_files(tmp_path):
    (tmp_path / "settings.json").write_text("{not json")
    assert SettingsStore(tmp_path, KNOWN).current == Settings()
    (tmp_path / "settings.json").write_text(json.dumps({"timeout": 999, "concurrency": 4, "disabled_sources": ["gone", "dns"]}))
    s = SettingsStore(tmp_path, KNOWN).current
    assert s.timeout == Settings().timeout  # invalid value dropped
    assert s.concurrency == 4
    assert s.disabled_sources == ("dns",)  # a source that no longer exists is forgotten


def test_store_without_data_dir_is_memory_only(tmp_path):
    store = SettingsStore(None, KNOWN)
    store.update({"timeout": 30})
    assert store.current.timeout == 30
    assert list(tmp_path.iterdir()) == []


def test_failed_update_changes_nothing(tmp_path):
    store = SettingsStore(tmp_path, KNOWN)
    with pytest.raises(SettingsError):
        store.update({"timeout": 20, "concurrency": 0})
    assert store.current == Settings()
    assert not (tmp_path / "settings.json").exists()
