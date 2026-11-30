"""
The league's chug record, and the commissioner's sign-off on a new one
(2026-11-30, Niko's report: the board kept crowning records that weren't
— Bowmen's "2.13s" was an 11.7s chug, James's "3.53s" really 5.75s, and
Niko's own "3.43s" record was him pouring, not chugging). The camera's
time is good to about a second, so a chug that beats the record waits
as 'pending' for the commissioner to watch it: Confirm, or Fix time with
the real seconds. Until then it's never anyone's record.

A chug counts toward records when its review is NULL (never needed one)
or 'confirmed'. Times under MIN_CHUG_SECONDS are leftovers of the
pre-2026-09-29 analyzer and never count.
"""
from app.chug_analyzer.contact import MIN_CHUG_SECONDS
from app.chug_analyzer.scoring import final_grade, score_chug_time

# For any query over chug_scores aliased cs.
COUNTS_AS_RECORD = (
    f"cs.chug_time_seconds >= {MIN_CHUG_SECONDS} AND (cs.record_review IS NULL OR cs.record_review = 'confirmed')"
)


async def league_record(conn, league_id: int, *, season: int | None = None, exclude_chug_id: int | None = None):
    """The fastest chug that counts — (chug id, owner name, seconds) —
    all seasons unless `season` is given, or None."""
    return await conn.fetchrow(
        f"""
        SELECT cs.id, owners.display_name, cs.chug_time_seconds::float AS seconds
        FROM chug_scores cs JOIN owners ON owners.owner_id = cs.owner_id
        WHERE cs.league_id = $1 AND cs.id <> $2 AND ($3::int IS NULL OR cs.season = $3) AND {COUNTS_AS_RECORD}
        ORDER BY cs.chug_time_seconds ASC LIMIT 1
        """,
        league_id, exclude_chug_id or 0, season,
    )


async def flag_if_record(conn, chug_id: int, league_id: int, seconds: float):
    """Marks a just-posted chug 'pending' when it beats the league record
    (by any amount — it's the commissioner's eyes that decide, not the
    margin). Returns the record it would beat, or None. A league's very
    first chug has nothing to beat and needs no review."""
    record = await league_record(conn, league_id, exclude_chug_id=chug_id)
    if record is None or seconds < MIN_CHUG_SECONDS or seconds >= record["seconds"]:
        return None
    await conn.execute("UPDATE chug_scores SET record_review = 'pending' WHERE id = $1", chug_id)
    return record


async def review_record(conn, chug_id: int, league_id: int, user_id: int, seconds: float | None = None) -> dict | None:
    """The commissioner's call on a chug: confirm its time, or replace it
    with the real one (`seconds`), which re-scores the time and the final
    grade. Either way it's then 'confirmed' if it beats the record and
    'rejected' if it doesn't. The camera's own time is kept in
    analyzer_seconds. None if there's no such chug in this league."""
    row = await conn.fetchrow(
        "SELECT chug_time_seconds::float AS seconds, smoothness_score::float AS smooth, hype_score::float AS hype "
        "FROM chug_scores WHERE id = $1 AND league_id = $2",
        chug_id, league_id,
    )
    if row is None:
        return None
    new_seconds = row["seconds"] if seconds is None else round(float(seconds), 2)
    record = await league_record(conn, league_id, exclude_chug_id=chug_id)
    status = "confirmed" if record is None or new_seconds < record["seconds"] else "rejected"
    final = final_grade(score_chug_time(new_seconds), row["smooth"], row["hype"])
    await conn.execute(
        """
        UPDATE chug_scores SET
            analyzer_seconds = CASE WHEN $3::numeric <> chug_time_seconds THEN COALESCE(analyzer_seconds, chug_time_seconds)
                                    ELSE analyzer_seconds END,
            chug_time_seconds = $3, final_score = $4,
            record_review = $5, record_reviewed_by_user_id = $6, record_reviewed_at = now()
        WHERE id = $1 AND league_id = $2
        """,
        chug_id, league_id, new_seconds, final, status, user_id,
    )
    return {"id": chug_id, "seconds": new_seconds, "final_score": final, "record_review": status}
