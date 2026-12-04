import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Barrier

from redis.exceptions import ConnectionError as RedisConnectionError

from quantpilot_market_data import cache as cache_module
from quantpilot_market_data.cache import MarketDataCache, RedisJsonCache


def test_concurrent_writers_publish_complete_entries(tmp_path, monkeypatch):
    cache = MarketDataCache(root=tmp_path, enabled=True)
    barrier = Barrier(2)
    original_replace = Path.replace
    payloads = [{"writer": index, "data": str(index) * 100_000} for index in range(2)]

    def synchronized_replace(source, target):
        barrier.wait(timeout=5)
        result = original_replace(source, target)
        # Every published response remains complete while another writer finishes.
        assert cache.read("shared").payload in payloads
        return result

    monkeypatch.setattr(Path, "replace", synchronized_replace)
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [
            executor.submit(cache.write, "shared", ttl_seconds=60, payload=payload)
            for payload in payloads
        ]
        entries = [future.result(timeout=10) for future in futures]

    assert [entry.payload for entry in entries] == payloads
    assert cache.read("shared").payload in payloads
    assert list(tmp_path.iterdir()) == [tmp_path / "shared.json"]


def test_failed_replace_preserves_previous_entry_and_cleans_temporary_file(tmp_path, monkeypatch):
    cache = MarketDataCache(root=tmp_path, enabled=True)
    cache.write("shared", ttl_seconds=60, payload={"version": 1})

    def fail_replace(source, target):
        raise OSError("read-only cache directory")

    monkeypatch.setattr(Path, "replace", fail_replace)
    assert cache.write("shared", ttl_seconds=60, payload={"version": 2}) is None
    assert cache.read("shared").payload == {"version": 1}
    assert list(tmp_path.iterdir()) == [tmp_path / "shared.json"]


def test_expired_reader_does_not_delete_a_concurrently_refreshed_entry(tmp_path, monkeypatch):
    cache = MarketDataCache(root=tmp_path, enabled=True)
    original_read = Path.read_text
    cache.write("shared", ttl_seconds=60, payload={"version": 1})
    cache_file = tmp_path / "shared.json"
    # The reader captures an expired version just before a writer refreshes it.
    expired_record = json.loads(original_read(cache_file))
    expired_record["expires_at"] = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    cache_file.write_text(json.dumps(expired_record), encoding="utf-8")

    def refresh_after_read(source, *args, **kwargs):
        raw = original_read(source, *args, **kwargs)
        cache.write("shared", ttl_seconds=60, payload={"version": 2})
        return raw

    monkeypatch.setattr(Path, "read_text", refresh_after_read)
    assert cache.read("shared") is None
    monkeypatch.setattr(Path, "read_text", original_read)
    assert cache.read("shared").payload == {"version": 2}


def test_disabled_or_zero_ttl_cache_does_not_create_files(tmp_path):
    root = tmp_path / "unused"
    disabled = MarketDataCache(root=root, enabled=False)
    assert disabled.write("shared", ttl_seconds=60, payload={}) is None
    assert disabled.read("shared") is None
    enabled = MarketDataCache(root=root, enabled=True)
    assert enabled.write("shared", ttl_seconds=0, payload={}) is None
    assert not root.exists()


class _FakeRedisClient:
    def __init__(self) -> None:
        self.store: dict[str, str] = {}
        self.fail_next = False
        self.get_calls = 0
        self.closed = False
        self.fail_on_close = False

    async def get(self, key: str) -> str | None:
        self.get_calls += 1
        if self.fail_next:
            self.fail_next = False
            raise RedisConnectionError("transient redis outage")
        return self.store.get(key)

    async def set(self, key: str, value: str, *, ex: int) -> None:
        if self.fail_next:
            self.fail_next = False
            raise RedisConnectionError("transient redis outage")
        self.store[key] = value

    async def delete(self, key: str) -> None:
        self.store.pop(key, None)

    async def ping(self) -> bool:
        if self.fail_next:
            self.fail_next = False
            raise RedisConnectionError("ping failed")
        return True

    async def aclose(self) -> None:
        self.closed = True
        if self.fail_on_close:
            raise RedisConnectionError("close error")


def test_redis_json_cache_recovers_after_cooldown_and_closes_safely(monkeypatch):
    clock = {"now": 100.0}
    monkeypatch.setattr(cache_module.time, "monotonic", lambda: clock["now"])

    fake_client = _FakeRedisClient()
    redis_cache = RedisJsonCache(
        url="redis://localhost:6379/0",
        enabled=True,
        cooldown_seconds=30.0,
    )
    redis_cache._client = fake_client

    async def scenario() -> None:
        assert await redis_cache.write("quote:000001", ttl_seconds=60, payload={"price": 10})
        assert await redis_cache.read("quote:000001") == {"price": 10}
        assert fake_client.get_calls == 1

        # Transient error triggers cooldown and skips Redis while inside the window.
        fake_client.fail_next = True
        assert await redis_cache.read("quote:000001") is None
        assert not redis_cache.available
        assert fake_client.get_calls == 2

        clock["now"] = 115.0
        assert not redis_cache.available
        assert await redis_cache.read("quote:000001") is None
        assert fake_client.get_calls == 2  # skipped during cooldown

        # After cooldown expires, Redis automatically recovers without /ready or restart.
        clock["now"] = 131.0
        assert redis_cache.available
        assert await redis_cache.read("quote:000001") == {"price": 10}
        assert fake_client.get_calls == 3

        # ping() also resets cooldown immediately on success.
        fake_client.fail_next = True
        assert await redis_cache.read("quote:000001") is None
        assert not redis_cache.available
        assert await redis_cache.ping() is True
        assert redis_cache.available

        # close() closes client safely even if underlying close raises, and is idempotent.
        fake_client.fail_on_close = True
        await redis_cache.close()
        assert fake_client.closed is True
        assert redis_cache._client is None
        await redis_cache.close()

    asyncio.run(scenario())


def test_app_lifespan_closes_intraday_and_screener_redis_caches(monkeypatch):
    from fastapi.testclient import TestClient

    from quantpilot_market_data import api
    from quantpilot_market_data.repositories import screener, sector_flow

    closed_labels: list[str] = []

    class _TrackingClient:
        def __init__(self, label: str) -> None:
            self.label = label

        async def aclose(self) -> None:
            closed_labels.append(self.label)

    original_screener_client = screener._SCREENER_REDIS_CACHE._client
    original_sector_client = sector_flow._SECTOR_CAPITAL_FLOW_REDIS_CACHE._client
    screener._SCREENER_REDIS_CACHE._client = _TrackingClient("screener")
    sector_flow._SECTOR_CAPITAL_FLOW_REDIS_CACHE._client = _TrackingClient("sector_flow")

    created_caches: list[RedisJsonCache] = []
    real_redis_cache_cls = api.RedisJsonCache

    def tracked_redis_cache(*args, **kwargs):
        instance = real_redis_cache_cls(*args, **kwargs)
        instance._client = _TrackingClient("intraday")
        created_caches.append(instance)
        return instance

    monkeypatch.setattr(api, "RedisJsonCache", tracked_redis_cache)
    try:
        app = api.create_app()
        with TestClient(app) as client:
            assert client.get("/health").status_code == 200
        assert "intraday" in closed_labels
        assert "screener" in closed_labels
        assert "sector_flow" in closed_labels
        assert created_caches[0]._client is None
        assert screener._SCREENER_REDIS_CACHE._client is None
    finally:
        screener._SCREENER_REDIS_CACHE._client = original_screener_client
        sector_flow._SECTOR_CAPITAL_FLOW_REDIS_CACHE._client = original_sector_client
