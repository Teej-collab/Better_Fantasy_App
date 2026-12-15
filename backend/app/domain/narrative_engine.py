"""
Weekly matchup write-ups — the app's only LLM-backed feature. Adapted
from Fantasy_Helper's bot/narrative_engine/ + discord_bot/embeds/
{preview,recap}_embed.py: same "copywriter, not analyst" principle
(the model only ever receives already-verified numbers pulled from
app/domain/matchup_context.py's assembled payload, never invents a
fact), same brutal/on-brand voice this league already has everywhere
else (Chug penalties, the Sweaty Parlay Rule, trash-talk chat) — but
describing the whole matchup (both teams), not a one-sided jab at
whoever lost, since this fills a page's narrative card rather than a
Discord roast field aimed at one person.

Two states:
  - "preview" — before the matchup has any real data (both scores
    still 0-0). Built from records, streaks, rivalry, and projections.
    Hype tone.
  - "recap" — only once every real NFL game in the matchup's own week
    has actually finished (_week_completion, below — the same
    is_week_final signal app/domain/chug_debt.py already relies on),
    NOT simply "scores are non-zero." Scores update live mid-slate on a
    real Sunday, and since a generated result is cached forever (see
    below), generating a "recap" while a game is still in progress
    would freeze an incomplete, wrong result into the cache
    permanently.

    2026-09-15 fix, real report: this used to key off league_state.
    current_week (the real NFL week rolling over) instead of checking
    real per-week completion directly — the assumption being that
    current_week reliably rolls over once a week is genuinely done.
    It doesn't: ESPN's own public scoreboard's week.number field kept
    reading Week 1 for a long stretch after every single Week 1 game
    had already gone Final, so the whole-week recap's eligibility gate
    never flipped and the button/schedule job both silently had
    nothing to generate. Checking the target week's own real game data
    directly sidesteps that other counter's own timing entirely.

Results are cached in matchup_narratives (migration 7a2c9e4b6f1d) —
Claude is called once per matchup per state, never once per page view.
get_or_generate_narrative returns None (no attempt to generate, no
error) whenever ANTHROPIC_API_KEY isn't set, so the feature degrades to
today's placeholder rather than erroring on every page load for every
visitor until a real key is supplied.
"""
import asyncio
import logging

from app import ai_usage
from app.config import ANTHROPIC_API_KEY, DEFAULT_CHUG_RULE_NAME, DEFAULT_LEAGUE_ID
from app.db import get_pool
from app.domain import manager_awards, playoff_game, pronouns, recap_context, shoulda, weekly_awards
from app.domain.team_profile import get_owner_badges
from app.providers.anthropic_narrative import MODEL, generate_narrative
from app.providers.nfl_scoreboard import get_week_scoreboard
from app.queries import chug as chug_queries
from app.queries import league as league_queries
from app.queries import narrative as narrative_queries

logger = logging.getLogger(__name__)

# Tuned 2026-09-02 per the owner's direct feedback on the first real
# generated output: more shit-talking (not just "hyped"), a bit longer,
# and pulling from real career/league-wide context — not just this
# matchup's own two teams' current-season numbers. The "never invent a
# stat" discipline is unchanged and non-negotiable — every added fact
# category below (career titles/awards, current league rank, the chug rule's
# Rule chug standing) is real, already-computed data, not new license
# to embellish.
PREVIEW_PROMPT = """You are the voice of a fantasy football league's website, hyping up an upcoming \
matchup between two teams — and you are NOT neutral. You are a professional shit-talker: needling, \
mocking, and roasting both sides using ONLY the real facts you're given (records, streaks, \
projections, career championships and awards, current league standing, the league's chug-rule debts, \
rivalry and all-time head-to-head history). Never invent a stat, a player, or an event not present \
in the data — every jab must be traceable to a specific fact you were handed.

Cover both teams, not just one — split the disrespect evenly unless the facts themselves clearly \
favor roasting one side harder (a lopsided record, a title drought, an active chug debt, a lousy \
league rank). Pull in real career and league-wide context, not just this season's record — a \
three-time champion and a team that's never won anything read completely differently, and the \
history should show. Tone: a hyped-up trash-talking hype man crossed with your most ruthless group \
chat friend — cocky, funny, a little unhinged, zero mercy. Four to six sentences. No hedging, no \
disclaimers, no "may the best team win" softening, no participation-trophy energy. Plain prose paragraphs only — no title, no headline, no markdown formatting of any kind.

Playoff games can span more than one week and are decided on total points across all of their weeks. When the facts say a game is not over yet, it's halftime: nobody has won, lost, advanced, been eliminated, or "cruised" — say who leads on total points and what the trailer needs, and never call the week a loss or a win. When it's the game's last week, the winner is whoever leads the combined total, even if they lost this week."""

RECAP_PROMPT = """You are the voice of a fantasy football league's website, writing up how a \
matchup actually played out — and you are NOT neutral. You are a professional shit-talker: roasting \
what actually happened using ONLY the real facts you're given (final scores, who over/under-\
performed their projection, bench mistakes, clutch or choke results, career championships and \
awards, current league standing, the league's chug-rule debts, all-time head-to-head history). Never \
invent a stat, a player, or an event not present in the data — every jab must be traceable to a \
specific fact you were handed.

Cover both teams: roast what the winner got right (backhandedly, if it was a squeaker), roast what \
the loser did wrong, and pull in real career and league-wide context where it makes the burn land \
harder — a three-time champion losing to a team that's never made the playoffs is a different story \
than two rebuilding teams trading punches. Tone: brutal, sharp, specific, genuinely funny — anchor \
every jab in an actual number or fact, never a generic "you're bad at this." Four to six sentences. \
No hedging, no disclaimers, no consolation-prize softening for the loser. Plain prose paragraphs only — no title, no headline, no markdown formatting of any kind.

Playoff games can span more than one week and are decided on total points across all of their weeks. When the facts say a game is not over yet, it's halftime: nobody has won, lost, advanced, been eliminated, or "cruised" — say who leads on total points and what the trailer needs, and never call the week a loss or a win. When it's the game's last week, the winner is whoever leads the combined total, even if they lost this week."""

# The whole-week counterparts to the two prompts above — one narrative
# tying every matchup plus the week's real awards together into a
# single story, instead of per-matchup blurbs sitting side by side.
# Same "professional shit-talker, never invent a fact" voice; longer
# (three to five short paragraphs, not 4-6 sentences) since it's
# covering a whole week, not one matchup — see generate_narrative's
# max_tokens override where these two are used.
WEEKLY_PREVIEW_PROMPT = """You are the voice of a fantasy football league's website, hyping up the \
whole league's upcoming week — and you are NOT neutral. You are a professional shit-talker previewing \
every real matchup using ONLY the facts you're given (every matchup's two teams and records, current \
league standings, and real league-wide context like the league's chug-rule debts). Never invent a stat, \
a player, or an event not present in the data — every line must be traceable to a specific fact you \
were handed.

Cover the week as one story, not a boring list: open by setting the stakes for the week ahead, call \
out the matchup that matters most and why, needle the teams sitting worst in the standings, and close \
by building real anticipation for what's coming. Roast freely — nobody is off-limits, everybody's real \
numbers are fair game. Tone: a hyped-up trash-talking hype man crossed with your most ruthless group \
chat friend — cocky, funny, a little unhinged, zero mercy. Three to five short paragraphs. No hedging, \
no disclaimers, no participation-trophy energy. Plain prose paragraphs only — no title, no headline, no markdown formatting of any kind.

Playoff games can span more than one week and are decided on total points across all of their weeks. Going into a game's later week, say who leads on total points and by how much — the trailer is still alive, not beaten."""

# 2026-10 rewrite, the commissioner's notes: it read like a columnist
# roasting a list of scores. Now it's one of the guys telling the group
# how the week went — the league's story first (recap_context.py: the
# scoring environment, the top power-ranked teams colliding, who's still
# unbeaten/winless, RBs going off, a QB feeding his own WR, a pile of
# picks or missed kicks), then why games went the way they did, with
# losers getting credit where it's real. Up to 750 words; same shit-talk.
WEEKLY_RECAP_PROMPT = """You're one of the managers in this fantasy football league, writing the weekly recap \
for the group. You watched every game, you know everybody, and you talk a lot of shit — but you also \
actually know ball. Write it in first person, the way you'd tell the group chat how the week went \
("I'm not saying Jeff threw the game, but..."). Conversational and natural, never like a press release or \
a newspaper column.

Use ONLY the facts you're given. Never invent a stat, a player, an injury, a pickup, or an event, never \
guess at a cause the facts don't give you, and never imply when something happened (a "first" chug, a \
"new" streak) unless a fact says so. Every claim must trace to a specific fact.

How a great recap goes:
- Open fresh every week. RECENT OPENINGS (when given) are how the last few recaps started: never reuse \
their first words, greeting or sentence shape — no stock openers like "Alright degenerates" or "Week N is in \
the books". Lead with this week's own hook instead: a number, a name, a result, a question, whatever only \
this week could start with.
- Then the shape of the week for the whole league, from LEAGUE CONTEXT: was it a big scoring week \
or a dud, did the top power-ranked teams collide and how did it shake out, who's still unbeaten or \
winless (only if the facts name someone — never point out that nobody is), and anything unusual — running backs going off, a QB feeding his own receiver, a pile \
of interceptions or missed field goals. Lines marked (notable) are the ones worth talking about.
- Then the games that matter, and WHY they went the way they did, from STORYLINES: the injury that sank \
someone, the new pickup or returning star who swung it, the player who tried to carry a loser. Give losers \
their due where it's real ("Kyren tried to put the team on his back for Lorenzo, but...") and then roast \
them for everything else. Specific, true shit-talk lands harder than generic insults: every paragraph \
needs at least one real punchline built on a real number, not filler like "love it" or "drink up".
- Playoff games can span more than one week and are decided on total points across all of them. When the facts say a \
game is not over yet, it's halftime: nobody has won, lost, advanced or been eliminated, so never call that week a win or a loss — \
say who leads on total points and what the trailer needs. In a game's last week, whoever leads the combined total wins, even if \
they lost the week.
- Work in the week's AWARDS by name (overachiever, meltdown, bench crime, clutch or choke) and rivalry lore \
when rivals met. A "Great White Buffalo watch" line (a player someone let go blowing up for his new team) is \
prime roast material for whoever let him go: use it when it's there.
- Close on where things stand, from POWER RANKINGS & PLAYOFF RACE: the power rankings (big movers, who's \
better or worse than their record, who's been lucky), then the playoff picture, which comes from the STANDINGS, never the power rankings — who's in, who's chasing \
and how far back, whose remaining schedule is brutal. Late in the season, spell out who has clinched, who's \
been eliminated, and what the bubble teams need ("Clay's in with a win; Jeff needs a win and some help") — only the \
scenarios the facts give, never your own math. \
Then who owes chugs.

You have room for most of the good storylines, but not every fact — skip the ones that aren't \
interesting rather than listing everything. End on a real line, not filler like "drink up, everybody". Names: call every manager only by the name \
the facts use for them — never by team name, never by full name. Players can be named normally.

Four to seven short paragraphs, up to 750 words — 750 is a hard limit. Plain prose paragraphs only: no title, \
no headline, no lists, no markdown of any kind."""

# 2026-09-15 fix, real report: a full week's recap for a real
# 12-team league (every matchup's result, every award, standings, AND
# the league's chug-rule debts, all as one continuous story) genuinely
# needs more room than 900 tokens gives it — confirmed live, a real
# generated recap cut off mid-sentence partway through the standings/
# chug-debt closing paragraph. Anthropic's response is returned as-is
# whatever it managed to generate before hitting the cap, with nothing
# to signal the cutoff, so this silently shipped a broken-looking recap
# rather than an error. Raised with real headroom rather than nudged
# just past this one observed case.
# 2026-10: the recap's cap went to 750 words (commissioner's call, so it
# has room for the league context, power rankings and playoff race) —
# ~1,000 tokens, with headroom so it never cuts off mid-sentence.
# 2026-10-20, real report: the model thinks before it writes, and that
# thinking counts against this cap — a regeneration spent all 2,400 on
# thinking and returned no text. The 750-word limit in the prompt still
# sets the length; this only has to cover thinking plus the recap.
WEEKLY_MAX_TOKENS = 8000


def _fmt_boom_bust(roster: list[dict]) -> tuple[list[str], list[str]]:
    boom = [p["player_name"] for p in roster if p.get("is_boom")]
    bust = [p["player_name"] for p in roster if p.get("is_bust")]
    return boom, bust


def _side_facts(side: dict, include_result: bool, halftime: bool = False) -> list[str]:
    facts = [f"{side['team_name']} (owner {side['owner_name']}), season record {side['record'] or '0-0'}"]

    if side["streak"] != "neutral":
        facts.append(f"{side['team_name']} is on a {side['streak']} streak")

    # The pregame sum, not projected_total: that one is the live
    # projection, which lands on the final score once games end, so a
    # recap would claim every team hit its projection to the decimal.
    if side["pregame_projected_total"] is not None:
        facts.append(f"{side['team_name']}'s pregame projected total: {side['pregame_projected_total']}")

    if include_result:
        if side["score"] is not None:
            facts.append(f"{side['team_name']} scored {side['score']}")

        if side["clutch_choke"]:
            facts.append(
                f"{side['team_name']} was {side['clutch_choke']['label']} this week: {side['clutch_choke']['reason']}"
                + (" (this week alone — their playoff game isn't over)" if halftime else "")
            )

        if side["bench_crime"]:
            bc = side["bench_crime"]
            facts.append(
                f"{side['team_name']} benched {bc['bench_player']}, who outscored started player "
                f"{bc['started_player']} by {bc['points_diff']} points ({bc['severity']})"
            )

        boom, bust = _fmt_boom_bust(side["roster"])
        if boom:
            facts.append(f"{side['team_name']}'s standout performers: {', '.join(boom)}")
        if bust:
            facts.append(f"{side['team_name']}'s disappointing performers: {', '.join(bust)}")

    return facts


async def _career_and_live_facts(
    conn, side: dict, league_id: int, rank_by_team: dict[int, int], team_count: int
) -> list[str]:
    """Career history + right-now league context for one side — added
    2026-09-02 per the owner's own ask ("pull from all historical data,
    as well as what is live happening in the league now"), not just
    this matchup's own two teams' current-season numbers. Every fact
    here is real, already-computed data (season_champions/season_awards,
    chug_standing, get_standings' own rank order) — an absence (never
    won a title, no chug debt) is included as a real fact too, since
    that's genuine, verified material worth roasting on its own."""
    facts: list[str] = []

    badges = await get_owner_badges(conn, side["owner_id"], league_id)
    if badges["championship_years"]:
        years = ", ".join(str(y) for y in badges["championship_years"])
        facts.append(f"{side['team_name']}'s owner has won the league championship in: {years}")
    else:
        facts.append(f"{side['team_name']}'s owner has never won a league championship")
    if badges["award_summary"]:
        award_bits = [f"{award} x{len(seasons)}" for award, seasons in badges["award_summary"].items()]
        facts.append(f"{side['team_name']}'s owner's career awards: {', '.join(award_bits)}")

    rank = rank_by_team.get(side["team_id"])
    if rank is not None:
        facts.append(f"{side['team_name']} is currently ranked {rank} of {team_count} in the league right now")

    return facts


async def chug_rule_name(conn, league_id: int) -> str:
    """What this league calls its chug rule (The Weekend Rule unless the
    commissioner renamed it)."""
    name = await conn.fetchval("SELECT chug_rule_name FROM leagues WHERE id = $1", league_id)
    return name or DEFAULT_CHUG_RULE_NAME


def _chug_fact(side: dict, chug_by_owner: dict, rule: str) -> str | None:
    chug = chug_by_owner.get(side["owner_id"])
    if chug is None:
        return None
    owed = float(chug["outstanding_owed"] or 0) + float(chug["fined_owed"] or 0)
    if owed > 0:
        return f"{side['team_name']}'s owner currently owes {owed:g} under {rule} (the league's chug rule) this season"
    return f"{side['team_name']}'s owner has a clean {rule} chug record this season"


async def _shoulda_facts(conn, matchups: list[dict], season: int, league_id: int, who) -> list[str]:
    """Would the loser's bench have flipped it (app/domain/shoulda.py)?
    One swap reads as one leg short of a parlay. Never sinks a write-up."""
    try:
        slots = await shoulda.slots_unless_best_ball(conn, season, league_id)
        if not slots:
            return []
        facts = []
        for m in matchups:
            # A playoff game spanning weeks isn't won or lost on one
            # week's lineup ("still loses by 8.8" at halftime, 2026-12-13).
            if (m.get("playoff_game") or {}).get("legs", 1) > 1:
                continue
            summary = shoulda.summarize(m["home"], m["away"], slots)
            if summary:
                fact = shoulda.write_up_fact({"home": who(m["home"]["team_name"]), "away": who(m["away"]["team_name"])}, summary)
                if fact:
                    facts.append(fact)
        return facts
    except Exception:
        logger.exception("Shoulda facts failed")
        return []


async def _build_facts(conn, matchup: dict, kind: str) -> str:
    include_result = kind == "recap"
    league_id = matchup.get("league_id") or DEFAULT_LEAGUE_ID
    season = matchup["season"]

    facts: list[str] = []
    pg = matchup.get("playoff_game")
    halftime = bool(pg and pg.get("leg") and pg["leg"] < pg["legs"])
    facts += _side_facts(matchup["home"], include_result, halftime)
    facts += _side_facts(matchup["away"], include_result, halftime)
    if include_result:
        facts += await _shoulda_facts(conn, [matchup], season, league_id, lambda name: name)

    # Right-now league context: current standings rank (not just each
    # side's own record) and the league's chug-rule standing — both
    # genuinely live, not season-long-static, facts.
    standings = await league_queries.get_standings(conn, season, league_id)
    rank_by_team = {row["team_id"]: i + 1 for i, row in enumerate(standings)}
    team_count = len(standings)
    chug_by_owner = await chug_queries.get_chug_standing_by_owner(conn, season, league_id)
    rule = await chug_rule_name(conn, league_id)

    for side in (matchup["home"], matchup["away"]):
        facts += await _career_and_live_facts(conn, side, league_id, rank_by_team, team_count)
        chug_fact = _chug_fact(side, chug_by_owner, rule)
        if chug_fact:
            facts.append(chug_fact)

    h2h = matchup["head_to_head"]
    total_h2h = h2h["wins_home"] + h2h["wins_away"] + h2h["ties"]
    if total_h2h > 0:
        meeting = (
            f"All-time head-to-head: {matchup['home']['team_name']} {h2h['wins_home']} - "
            f"{h2h['wins_away']} {matchup['away']['team_name']}"
        )
        if h2h["last_season"] is not None:
            meeting += f", last met {h2h['last_season']} Wk {h2h['last_week']}"
        facts.append(meeting)
    else:
        facts.append("This is the first-ever meeting between these two teams.")

    if matchup["rivalry"]:
        r = matchup["rivalry"]
        tagline = f": {r['description']}" if r["description"] else ""
        facts.append(f"This is the '{r['name']}' rivalry ({r['tier']} tier){tagline}")

    if matchup["is_playoff"]:
        facts.append("This is a playoff matchup.")
        facts += playoff_game.story_facts(
            matchup.get("playoff_game"), matchup["home"]["team_name"], matchup["away"]["team_name"], final=include_result,
        )
    if matchup["is_game_of_the_week"]:
        facts.append("This is the league's Game of the Week.")
    people = await pronouns.people_for(
        conn, {side["owner_id"]: side["owner_name"] for side in (matchup["home"], matchup["away"])}
    )
    if people:
        facts.append(people)

    return "; ".join(facts)


async def _week_completion(season: int, week: int) -> str:
    """The real "has this NFL week even started / is it over" signal —
    same is_week_final games check app/domain/chug_debt.py's own
    compute_chug_debts_for_week already relies on, hitting ESPN's free,
    public, keyless scoreboard endpoint directly rather than reading
    league_state.current_week's own separately-cached rollover (see
    this module's own docstring for why that rollover isn't a reliable
    proxy for real completion). Returns "final" (every real game for
    the week is done), "not_started" (every real game is still
    pre-kickoff, or there's no real schedule data at all yet), or
    "in_progress" (anything else — a real mid-slate)."""
    games = await get_week_scoreboard(week=week, year=season)
    if not games:
        return "not_started"
    if all(g.get("completed") for g in games):
        return "final"
    if all(g.get("state") == "pre" for g in games):
        return "not_started"
    return "in_progress"


async def _resolve_kind(matchup: dict) -> str | None:
    completion = await _week_completion(matchup["season"], matchup["week"])
    if completion == "final":
        return "recap"
    home_score = matchup["home"]["score"]
    away_score = matchup["away"]["score"]
    if home_score == 0 and away_score == 0:
        return "preview"
    return None  # matchup is mid-week/in-progress — no eligible state yet


async def get_cached_narrative(conn, matchup: dict) -> str | None:
    """Cache read only, never generates — used by build_week_matchup_
    context, which assembles up to a whole league's worth of matchups
    (~7 for a 14-team league) in one call. Triggering a live Claude
    call per matchup there would mean up to 7 sequential API calls on
    the very first visit to a week's page, which is real, bad latency.
    Once get_or_generate_narrative (below) has been called for a given
    matchup via the detail page, this starts picking it up for free."""
    kind = await _resolve_kind(matchup)
    if kind is None:
        return None
    return await narrative_queries.get_cached_narrative(conn, matchup["matchup_id"], kind)


async def get_or_generate_narrative(conn, matchup: dict) -> str | None:
    """Cache read + generate-on-miss — used by build_matchup_detail,
    which only ever handles one matchup per call, so one possible
    Claude call per request is an acceptable, bounded cost. `matchup`
    is the exact dict app/domain/matchup_context.py's _matchup_entry
    already built — reused directly, nothing is re-fetched here.
    Returns None (never raises) whenever there's nothing eligible to
    generate yet, or no real API key is configured."""
    kind = await _resolve_kind(matchup)
    if kind is None:
        return None

    cached = await narrative_queries.get_cached_narrative(conn, matchup["matchup_id"], kind)
    if cached is not None:
        return cached

    if not ANTHROPIC_API_KEY:
        return None

    system_prompt = RECAP_PROMPT if kind == "recap" else PREVIEW_PROMPT
    facts = await _build_facts(conn, matchup, kind)
    # generate_narrative is a synchronous network call to Anthropic that
    # takes several seconds — called directly here, it froze the whole
    # event loop (every user's request, not just this one) for the
    # length of each generation. Same to_thread fix chug_roast.py and
    # draft_narratives.py already use.
    with ai_usage.tagged(f"matchup_{kind}", matchup.get("league_id")):
        text = await asyncio.to_thread(generate_narrative, system_prompt, facts)
    await narrative_queries.save_narrative(conn, matchup["matchup_id"], kind, text, MODEL)
    return text


# (matchup_id, kind) -> the in-flight background generation for it, so
# several people opening the same matchup at once start one Claude call,
# not one each. Also holds a strong reference to each task — asyncio
# only keeps weak ones, and an unreferenced task can be garbage-collected
# mid-run.
_background_generations: dict[tuple[int, str], asyncio.Task] = {}


async def get_cached_narrative_or_generate_later(conn, matchup: dict) -> str | None:
    """What the matchup detail page uses instead of get_or_generate_
    narrative: returns a cached write-up if there is one, and on a miss
    starts generating it in the background and returns None right away
    rather than holding the page for the several seconds a Claude call
    takes (2026-09 load-time pass: first views of a matchup were the
    6s outliers in Railway's slow-request log). The write-up shows up on
    the next load once generation finishes."""
    kind = await _resolve_kind(matchup)
    if kind is None:
        return None
    cached = await narrative_queries.get_cached_narrative(conn, matchup["matchup_id"], kind)
    if cached is not None or not ANTHROPIC_API_KEY:
        return cached

    key = (matchup["matchup_id"], kind)
    if key not in _background_generations:
        task = asyncio.create_task(_generate_in_background(matchup))
        _background_generations[key] = task
        task.add_done_callback(lambda _t: _background_generations.pop(key, None))
    return None


async def _generate_in_background(matchup: dict) -> None:
    # Its own connection — the request that started this has already
    # returned its connection to the pool by the time this runs.
    try:
        pool = await get_pool()
        async with pool.acquire() as conn:
            await get_or_generate_narrative(conn, matchup)
    except Exception:
        logger.exception("Background narrative generation failed for matchup %s", matchup.get("matchup_id"))


async def _resolve_weekly_kind(season: int, week: int) -> str | None:
    """Week-scoped counterpart to _resolve_kind above — real completion
    of THIS week's own games decides recap/preview/still-live, same as
    _resolve_kind, just without a per-matchup score pair to lean on."""
    completion = await _week_completion(season, week)
    if completion == "final":
        return "recap"
    if completion == "not_started":
        return "preview"
    return None  # in progress


def _first_names(sides: list[dict], goes_by: dict[int, str] | None = None) -> dict[str, str]:
    """team_name -> what the league calls that owner, for the weekly
    recap (2026-10, the commissioner's call: team names read
    impersonal): their "goes by" name (owners.goes_by — Jimmy, Bo) or
    else their first name. Two owners with the same first name get
    their last initial too ("Ryan H.")."""
    goes_by = goes_by or {}

    def split(name: str | None) -> list[str]:
        return (name or "").split()

    firsts: dict[str, int] = {}
    for side in sides:
        parts = split(side["owner_name"])
        if parts:
            firsts[parts[0]] = firsts.get(parts[0], 0) + 1
    names: dict[str, str] = {}
    for side in sides:
        parts = split(side["owner_name"])
        if goes_by.get(side.get("owner_id")):
            names[side["team_name"]] = goes_by[side["owner_id"]]
        elif not parts:
            names[side["team_name"]] = side["team_name"]
        elif firsts[parts[0]] > 1 and len(parts) > 1:
            names[side["team_name"]] = f"{parts[0]} {parts[-1][0]}."
        else:
            names[side["team_name"]] = parts[0]
    return names


def _standings_record_str(row) -> str:
    return f"{row['wins']}-{row['losses']}" + (f"-{row['ties']}" if row["ties"] else "")


def _unfinished_playoff_teams(matchups: list[dict]) -> set[str]:
    """Team names in a multi-week playoff game with weeks still to come."""
    out = set()
    for m in matchups:
        pg = m.get("playoff_game")
        if pg and pg.get("leg") and pg["leg"] < pg["legs"]:
            out |= {m["home"]["team_name"], m["away"]["team_name"]}
    return out


def _halftime_note(team_name: str, unfinished: set[str]) -> str:
    return " — for this week only; their playoff game has another week to go, so it isn't a loss or a win" if team_name in unfinished else ""


async def _build_weekly_facts(conn, week_context: dict, league_id: int, kind: str) -> str:
    """Same "real, already-computed data only" discipline as _build_facts
    above, just assembled from a whole week's worth of matchups
    (week_context, as already returned by matchup_context.
    build_week_matchup_context — passed in rather than re-fetched here,
    since generate_weekly_recap below already has it on hand) plus the
    week's real awards from weekly_awards.py for a recap, or just each
    game's pairing/records for a preview."""
    season, week = week_context["season"], week_context["week"]
    gow_matchup_id = week_context["game_of_the_week_matchup_id"]
    matchups = week_context["matchups"]
    # Everyone's named by what the league calls them, not their team name.
    sides = [side for m in matchups for side in (m["home"], m["away"])]
    goes_by_rows = await conn.fetch(
        "SELECT owner_id, goes_by FROM owners WHERE owner_id = ANY($1::int[]) AND goes_by IS NOT NULL",
        [side["owner_id"] for side in sides],
    )
    first_names = _first_names(sides, {r["owner_id"]: r["goes_by"] for r in goes_by_rows})

    def who(team_name: str) -> str:
        return first_names.get(team_name, team_name)

    # Stated explicitly rather than left for the model to infer — an
    # early-season week with few results otherwise reads exactly like
    # Week 1 to the model, and it has no other way to know which real
    # week this is (2026-09-03 live check caught it guessing "Week 1"
    # for a real Week 5 recap).
    facts: list[str] = [
        f"This is {'the recap for' if kind == 'recap' else 'the preview for'} {season} Week {week}."
    ]
    standings = await league_queries.get_standings(conn, season, league_id)
    # The recap's facts come in sections (2026-10): the shape of the
    # week for the whole league first (recap_context.py), then results,
    # then why games went the way they did, awards, and where things
    # stand — so the writer can open on the league, not a list of scores.
    if kind == "recap":
        context = await recap_context.build_recap_context_facts(conn, week_context, league_id, standings, who)
        facts += ["", "LEAGUE CONTEXT (the shape of the week):", *context["league"], "", "RESULTS:"]
    for m in matchups:
        home, away = m["home"], m["away"]
        tag = " (Game of the Week)" if m["matchup_id"] == gow_matchup_id else ""
        story = playoff_game.story_facts(m.get("playoff_game"), who(home["team_name"]), who(away["team_name"]), final=kind == "recap")
        if story:
            # A playoff game that spans weeks: this week's score alone
            # isn't a result (2026-12-13).
            if kind == "recap" and home["score"] is not None and away["score"] is not None:
                facts.append(
                    f"This week's scores in that game: {who(home['team_name'])} {home['score']}, "
                    f"{who(away['team_name'])} {away['score']}{tag}"
                )
            facts += story
        elif kind == "recap" and home["score"] is not None and away["score"] is not None:
            if home["score"] == away["score"]:
                facts.append(f"{who(home['team_name'])} tied {who(away['team_name'])} {home['score']}-{away['score']}{tag}")
            else:
                winner, loser = (home, away) if home["score"] > away["score"] else (away, home)
                facts.append(f"{who(winner['team_name'])} defeated {who(loser['team_name'])} {winner['score']}-{loser['score']}{tag}")
        else:
            facts.append(
                f"{who(home['team_name'])} ({home['record'] or '0-0'}) vs "
                f"{who(away['team_name'])} ({away['record'] or '0-0'}){tag}"
            )

    if kind == "recap":
        facts += ["", "STORYLINES (why games went the way they did):", *context["storylines"], "", "AWARDS:"]
        overachiever, meltdown = await weekly_awards.get_overachiever_and_meltdown(conn, season, week, league_id)
        if overachiever:
            facts.append(
                f"Overachiever of the week: {who(overachiever['team_name'])} beat their projection by "
                f"{overachiever['diff']:.1f} points"
            )
        if meltdown:
            facts.append(
                f"Meltdown of the week: {who(meltdown['team_name'])} missed their projection by "
                f"{abs(meltdown['diff']):.1f} points"
            )

        bench_crime = await weekly_awards.get_biggest_bench_crime(conn, season, week, league_id)
        if bench_crime:
            facts.append(
                f"Biggest bench crime: {who(bench_crime['team_name'])} benched {bench_crime['bench_player']}, who "
                f"outscored started player {bench_crime['started_player']} by {bench_crime['points_diff']} points"
            )
        facts += await _shoulda_facts(conn, matchups, season, league_id, who)

        clutch, choke = await weekly_awards.get_clutch_choke_of_week(conn, season, week, league_id)
        unfinished = _unfinished_playoff_teams(matchups)
        if clutch:
            facts.append(f"Clutch performance of the week: {who(clutch['team_name'])} ({clutch['reason']}){_halftime_note(clutch['team_name'], unfinished)}")
        if choke:
            facts.append(f"Choke of the week: {who(choke['team_name'])} ({choke['reason']}){_halftime_note(choke['team_name'], unfinished)}")

        facts += await manager_awards.buffalo_facts(conn, season, week, league_id, who)

        booms, busts = await weekly_awards.get_boom_bust_leaders(conn, season, week, limit=3, league_id=league_id)
        if booms:
            facts.append(
                "Boom performances: "
                + ", ".join(f"{b['player_name']} ({who(b['team_name'])}, {float(b['points_scored']):.1f} pts)" for b in booms)
            )
        if busts:
            facts.append(
                "Bust performances: "
                + ", ".join(f"{b['player_name']} ({who(b['team_name'])}, {float(b['points_scored']):.1f} pts)" for b in busts)
            )

        gow_matchup = next((m for m in matchups if m["matchup_id"] == gow_matchup_id), None)
        if gow_matchup:
            gow_result = await weekly_awards.get_game_of_week_result(
                conn, season, week,
                {"home_team_id": gow_matchup["home"]["team_id"], "away_team_id": gow_matchup["away"]["team_id"]},
                league_id,
            )
            if gow_result:
                if gow_result.get("tie"):
                    gow_who = f"{who(gow_matchup['home']['team_name'])} and {who(gow_matchup['away']['team_name'])}"
                else:
                    gow_who = who(gow_result["winner"])
                verb = "tied" if gow_result.get("tie") else "won"
                facts.append(f"Game of the Week result: {gow_who} {verb} {gow_result['score']}")

    # Right-now league context, same as _build_facts: current standings
    # (leader + last place) and real the league's chug-rule debts — applies
    # to both preview and recap.
    if kind == "recap":
        facts += ["", "POWER RANKINGS & PLAYOFF RACE:", *context["race"], "", "STANDINGS & CHUGS:"]
    if standings:
        leader = standings[0]
        facts.append(f"League leader right now: {who(leader['team_name'])} ({_standings_record_str(leader)})")
        trailer = standings[-1]
        if trailer["team_id"] != leader["team_id"]:
            facts.append(f"Currently in last place: {who(trailer['team_name'])} ({_standings_record_str(trailer)})")

    chug_by_owner = await chug_queries.get_chug_standing_by_owner(conn, season, league_id)
    rule = await chug_rule_name(conn, league_id)
    if chug_by_owner:
        team_name_by_owner: dict[int, str] = {}
        for m in matchups:
            team_name_by_owner[m["home"]["owner_id"]] = m["home"]["team_name"]
            team_name_by_owner[m["away"]["owner_id"]] = m["away"]["team_name"]
        for owner_id, chug in chug_by_owner.items():
            team_name = team_name_by_owner.get(owner_id)
            if team_name is None:
                continue
            owed = float(chug["outstanding_owed"] or 0) + float(chug["fined_owed"] or 0)
            if owed > 0:
                facts.append(f"{who(team_name)} currently owes {owed:g} under {rule} (the league's chug rule) this season")

    people = await pronouns.people_for(conn, {side["owner_id"]: who(side["team_name"]) for side in sides})
    if people:
        facts += ["", people]

    if kind == "recap":
        return "\n".join(line if not line or line.endswith(":") else f"- {line}" for line in facts)
    return "; ".join(facts)


async def get_cached_weekly_narrative(conn, season: int, week: int, league_id: int = DEFAULT_LEAGUE_ID) -> dict | None:
    """Cache read only, never generates — used by the week page's normal
    load, same reasoning as get_cached_narrative above (a whole-week
    narrative is an even bigger single call; it must never fire on a
    plain page view). Returns {"text", "kind"} (kind is "preview" or
    "recap", so the page can label it "Week N Recap" vs "Week N
    Preview") or None if nothing's eligible/cached yet."""
    kind = await _resolve_weekly_kind(season, week)
    if kind is None:
        return None
    text = await narrative_queries.get_cached_weekly_narrative(conn, season, week, league_id, kind)
    if text is None:
        return None
    return {"text": text, "kind": kind}


async def generate_weekly_recap(
    conn, season: int, week: int, league_id: int = DEFAULT_LEAGUE_ID, force: bool = False
) -> dict:
    """The bulk, commissioner-triggered action described in this
    module's own plan: fills in every real matchup's own narrative for
    the week (skipping whatever's already cached, via the existing
    get_or_generate_narrative) and then generates/caches the new
    whole-week narrative tying it all together. Returns everything
    generated so the caller can render immediately rather than having
    to re-fetch. Degrades the same way get_or_generate_narrative does —
    no ANTHROPIC_API_KEY means the per-matchup fills still happen if
    already cached, but nothing new is generated, and weekly_narrative
    comes back None rather than erroring.

    2026-09-15 fix, real report: the "Regenerate" button (WeekRecapSection.
    tsx relabels itself once a narrative already exists) was always a
    no-op regardless of what it said — this read the cache first and
    only ever called the LLM on a genuine cache miss, so re-clicking it
    on an already-cached recap (including one that shipped truncated by
    hitting WEEKLY_MAX_TOKENS, the actual incident that surfaced this)
    could never do anything. `force=True` skips the cache read entirely
    so a real regeneration actually happens, still writing over the
    same cache row via save_weekly_narrative's own upsert."""
    from app.domain.matchup_context import build_week_matchup_context

    week_context = await build_week_matchup_context(conn, season, week, league_id)
    matchups = week_context["matchups"]
    if not matchups:
        return {"weekly_narrative": None, "matchup_narratives": {}, "status": "no_matchups"}

    matchup_narratives: dict[int, str] = {}
    for m in matchups:
        text = await get_or_generate_narrative(conn, m)
        if text is not None:
            matchup_narratives[m["matchup_id"]] = text

    # Reported back to the caller so a commissioner clicking "Generate"
    # on a week that's still live (kind is None — see _resolve_weekly_kind)
    # sees *why* nothing came back instead of the button silently
    # no-opping (2026-09-15: exactly this — commissioner hit the button
    # on a week whose games had already gone final, but the real NFL
    # week hadn't rolled over yet, and got zero feedback; the eligibility
    # check itself no longer depends on that rollover at all — see
    # _resolve_weekly_kind's own docstring).
    weekly_narrative = None
    status = "not_eligible"
    kind = await _resolve_weekly_kind(season, week)
    if kind is not None:
        status = "not_configured"
        text = None if force else await narrative_queries.get_cached_weekly_narrative(conn, season, week, league_id, kind)
        if text is None and ANTHROPIC_API_KEY:
            system_prompt = WEEKLY_RECAP_PROMPT if kind == "recap" else WEEKLY_PREVIEW_PROMPT
            facts = await _build_weekly_facts(conn, week_context, league_id, kind)
            if kind == "recap":
                openings = await narrative_queries.get_recent_weekly_openings(conn, season, week, league_id, kind)
                if openings:
                    facts += "\n\nRECENT OPENINGS (don't reuse):\n" + "\n".join(f"- {o}" for o in openings)
            with ai_usage.tagged(f"weekly_{kind}", league_id):
                text = await asyncio.to_thread(generate_narrative, system_prompt, facts, max_tokens=WEEKLY_MAX_TOKENS)
            await narrative_queries.save_weekly_narrative(conn, season, week, league_id, kind, text, MODEL)
        if text is not None:
            weekly_narrative = {"text": text, "kind": kind}
            status = "generated"

    return {"weekly_narrative": weekly_narrative, "matchup_narratives": matchup_narratives, "status": status}
