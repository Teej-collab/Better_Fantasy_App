"""The league's chug record and the commissioner's sign-off on a new one
(app/domain/chug_record.py, POST /chug/{id}/record-review)."""
import pytest
from httpx import ASGITransport, AsyncClient

from app.auth.session import create_session_token
from app.config import DEFAULT_LEAGUE_ID
from app.domain import chug_record, chug_roast
from app.main import app
from app.queries import leagues as league_queries
from tests.conftest import TEST_SEASON, make_safe_session_user_id_for_owner

_SESSION_SECRET = "test-secret-thats-at-least-32-bytes-long"


async def _seed_owner(pool, suffix):
    async with pool.acquire() as conn:
        return await conn.fetchval(
            "INSERT INTO owners (espn_member_id, display_name) VALUES ($1, $2) RETURNING owner_id",
            f"test-chugrecord-owner-{suffix}", f"Record {suffix}",
        )


async def _chug(pool, owner_id, seconds, review=None, smooth=10, hype=5):
    async with pool.acquire() as conn:
        return await conn.fetchval(
            "INSERT INTO chug_scores (owner_id, chug_time_seconds, smoothness_score, hype_score, final_score, "
            "season, week, league_id, record_review) VALUES ($1, $2, $3, $4, 7, $5, 1, $6, $7) RETURNING id",
            owner_id, seconds, smooth, hype, TEST_SEASON, DEFAULT_LEAGUE_ID, review,
        )


async def _row(pool, chug_id):
    async with pool.acquire() as conn:
        return await conn.fetchrow(
            "SELECT chug_time_seconds::float AS seconds, analyzer_seconds::float AS analyzer, final_score::float AS final, "
            "record_review FROM chug_scores WHERE id = $1",
            chug_id,
        )


async def test_only_reviewed_or_ordinary_chugs_hold_the_record(pool):
    niko, bowmen, james = await _seed_owner(pool, "n"), await _seed_owner(pool, "b"), await _seed_owner(pool, "j")
    await _chug(pool, niko, 4.1)
    await _chug(pool, bowmen, 2.13, review="pending")
    await _chug(pool, james, 3.0, review="rejected")
    await _chug(pool, james, 0.7)  # a pre-rebuild analyzer leftover
    async with pool.acquire() as conn:
        record = await chug_record.league_record(conn, DEFAULT_LEAGUE_ID)
    assert (record["display_name"], record["seconds"]) == ("Record n", 4.1)


async def test_beating_the_record_waits_for_the_commissioner(pool):
    niko, bowmen = await _seed_owner(pool, "n"), await _seed_owner(pool, "b")
    await _chug(pool, niko, 4.1)
    slow = await _chug(pool, bowmen, 6.0)
    fast = await _chug(pool, bowmen, 3.9)
    async with pool.acquire() as conn:
        assert await chug_record.flag_if_record(conn, slow, DEFAULT_LEAGUE_ID, 6.0) is None
        beaten = await chug_record.flag_if_record(conn, fast, DEFAULT_LEAGUE_ID, 3.9)
    assert beaten["seconds"] == 4.1
    assert (await _row(pool, slow))["record_review"] is None
    assert (await _row(pool, fast))["record_review"] == "pending"


async def test_first_chug_in_a_league_needs_no_review(pool):
    owner = await _seed_owner(pool, "first")
    chug = await _chug(pool, owner, 5.0)
    async with pool.acquire() as conn:
        assert await chug_record.flag_if_record(conn, chug, DEFAULT_LEAGUE_ID, 5.0) is None


async def test_fixing_the_time_rescores_and_keeps_the_cameras(pool):
    niko, bowmen = await _seed_owner(pool, "n"), await _seed_owner(pool, "b")
    await _chug(pool, niko, 4.1)
    chug = await _chug(pool, bowmen, 2.13, review="pending", smooth=10, hype=5)
    async with pool.acquire() as conn:
        result = await chug_record.review_record(conn, chug, DEFAULT_LEAGUE_ID, user_id=1, seconds=11.7)
    # 11.7s: time score 7 - 6.7 = 0.3 -> 0.3*0.5 + 10*0.3 + 5*0.2 = 4.15
    assert result == {"id": chug, "seconds": 11.7, "final_score": 4.15, "record_review": "rejected"}
    row = await _row(pool, chug)
    assert (row["seconds"], row["analyzer"], row["record_review"]) == (11.7, 2.13, "rejected")


async def test_confirming_keeps_the_time_and_makes_it_the_record(pool):
    niko, ian = await _seed_owner(pool, "n"), await _seed_owner(pool, "i")
    await _chug(pool, niko, 4.1)
    chug = await _chug(pool, ian, 3.6, review="pending")
    async with pool.acquire() as conn:
        result = await chug_record.review_record(conn, chug, DEFAULT_LEAGUE_ID, user_id=1)
        record = await chug_record.league_record(conn, DEFAULT_LEAGUE_ID)
    assert result["record_review"] == "confirmed" and result["seconds"] == 3.6
    assert (await _row(pool, chug))["analyzer"] is None
    assert record["id"] == chug


async def test_roast_is_told_a_pending_record_is_not_one_yet(pool):
    niko, bowmen = await _seed_owner(pool, "n"), await _seed_owner(pool, "b")
    await _chug(pool, niko, 4.1)
    chug = await _chug(pool, bowmen, 2.13, review="pending")
    result = {"duration_seconds": 2.13, "final": 8, "time_score": 10, "smoothness_score": 10, "hype_score": 2}
    async with pool.acquire() as conn:
        facts = await chug_roast.gather_facts(
            conn, chug_id=chug, owner_id=bowmen, owner_name="Record b", season=TEST_SEASON, league_id=DEFAULT_LEAGUE_ID,
            result=result, owed_before=0, owed_after=0, fined_owed=0, posted_by_commissioner=False, record_pending=True,
        )
    assert "League record, all seasons (before this one): Record n, 4.10s" in facts
    assert "NOT a record yet" in facts


def _client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def _cookies(pool, owner_id, role):
    user_id = await make_safe_session_user_id_for_owner(pool, owner_id)
    async with pool.acquire() as conn:
        await league_queries.add_member(conn, DEFAULT_LEAGUE_ID, user_id, role)
    return {"session": create_session_token(_SESSION_SECRET, user_id=user_id, owner_id=owner_id, discord_user_id=None, is_commissioner=False)}


@pytest.mark.parametrize("role, status", [("member", 403), ("commissioner", 200)])
async def test_only_the_commissioner_reviews(pool, monkeypatch, role, status):
    monkeypatch.setenv("SESSION_SECRET", _SESSION_SECRET)
    niko, bowmen = await _seed_owner(pool, "n"), await _seed_owner(pool, "b")
    await _chug(pool, niko, 4.1)
    chug = await _chug(pool, bowmen, 2.13, review="pending")
    async with _client() as client:
        res = await client.post(
            f"/chug/{chug}/record-review", json={"seconds": 11.7}, cookies=await _cookies(pool, bowmen, role)
        )
        assert res.status_code == status
        feed = await client.get(f"/chug/feed?season={TEST_SEASON}", cookies=await _cookies(pool, niko, "member"))
    mine = next(c for c in feed.json()["chugs"] if c["id"] == chug)
    assert (mine["seconds"], mine["record_review"]) == ((11.7, "rejected") if status == 200 else (2.13, "pending"))


async def test_upload_that_beats_the_record_waits_and_tells_the_commissioner(pool, monkeypatch):
    monkeypatch.setenv("SESSION_SECRET", _SESSION_SECRET)
    monkeypatch.setenv("ACTIVE_SEASON", str(TEST_SEASON))
    result = {"can_to_mouth": True, "duration_seconds": 2.13, "time_score": 10, "smoothness_score": 10, "hype_score": 2, "final": 8.4}
    facts_seen, pushed = [], []

    async def fake_analysis(path):
        return dict(result)

    async def fake_roast(facts):
        facts_seen.append(facts)
        return None

    async def fake_review_push(conn, league_id, chug_id, owner_name, seconds, record_name, record_seconds):
        pushed.append((owner_name, seconds, record_name, record_seconds))

    monkeypatch.setattr("app.routers.chug.run_chug_analysis", fake_analysis)
    monkeypatch.setattr("app.routers.chug.chug_storage.chug_storage_configured", lambda: False)
    monkeypatch.setattr("app.domain.chug_roast.write_roast", fake_roast)
    monkeypatch.setattr("app.routers.chug.notify_record_review", fake_review_push)

    niko, bowmen = await _seed_owner(pool, "n"), await _seed_owner(pool, "b")
    await _chug(pool, niko, 4.1)
    async with _client() as client:
        client.cookies.update(await _cookies(pool, bowmen, "member"))
        body = (await client.post("/chug/upload", files={"video": ("c.mov", b"x", "video/quicktime")})).json()
    assert body["record_review"] == "pending"
    assert (await _row(pool, body["id"]))["record_review"] == "pending"
    assert pushed == [("Record b", 2.13, "Record n", 4.1)]
    assert "NOT a record yet" in facts_seen[0]
