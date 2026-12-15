"""
Turns a notification type + data into the actual title/body/url a
device shows — the one place that owns The Weekend's notification
copy, so it never gets hand-written inline at each call site. Every
formatter returns the same shape the frontend's service worker expects
(see frontend/public/sw.js's push handler): {title, body, icon, badge,
url, data}. `url` is what a tap navigates to — every formatter sets a
real destination, never a bare "/" (per the explicit "don't just send
everything to the homepage" requirement).

Fantasy-activity formatters (touchdowns, red zone, lead changes) are
called from app/notifications/fantasy_events.py; injury and player news
formatters from app/notifications/injury_events.py.
"""
import datetime

_DEFAULT_ICON = "/images/icon-192.png"
_BODY_PREVIEW_LENGTH = 120
# Error alerts get room for a full sentence — the point is to say what
# happened without opening the app.
_ADMIN_ERROR_BODY_LENGTH = 240


def _payload(
    title: str, body: str, url: str, type_: str, tag: str | None = None, *, category: str | None = None, extra: dict | None = None
) -> dict:
    """Every notification goes through here so the shape never drifts.
    `url` is repeated inside `data` because that's where the service
    worker's notificationclick handler (frontend/public/sw.js) and the
    native app's tap handler (NativePushRegistration.tsx) read it from —
    a top-level url alone used to be dropped on the web, so every tap
    opened the homepage. `tag` lets a newer notification replace an
    older one about the same thing (a lead flipping back and forth, a
    team re-entering the red zone) instead of stacking up. `category`
    (2026-11-08) is the iPhone's set of buttons on the notification
    (mobile/src/lib/notificationActions.ts), and `extra` the ids those
    buttons act on, plus `expires` (ISO time) for a push that's useless
    after a point, so quiet hours don't deliver it late."""
    data = {"type": type_, "url": url, **(extra or {})}
    if tag:
        data["tag"] = tag
    if category:
        data["category"] = category
    return {
        "title": title,
        "body": body,
        "icon": _DEFAULT_ICON,
        "badge": _DEFAULT_ICON,
        "url": url,
        "tag": tag,
        "data": data,
    }


def test_notification() -> dict:
    return _payload(
        "🔔 Test Notification", "The Weekend notifications are working.",
        "/settings?section=notifications", "test",
    )


def _preview(body: str) -> str:
    body = body.strip()
    if len(body) <= _BODY_PREVIEW_LENGTH:
        return body
    return body[:_BODY_PREVIEW_LENGTH].rstrip() + "…"


def _chat_url(conversation_id: int) -> str:
    # 2026-09 fix, real report: every chat push used to land on bare
    # /chat regardless of which conversation the message was actually
    # in — ChatApp.tsx always defaults to the first/most-recent
    # conversation, so tapping a notification for an OLDER thread (or
    # any thread that isn't already the most recent) silently opened
    # the wrong one. frontend/src/app/(chat)/chat/page.tsx now reads
    # this query param and pre-selects the matching conversation.
    return f"/chat?conversation={conversation_id}"


def _chat(title: str, body: str, conversation_id: int, type_: str) -> dict:
    """A chat push carries a Reply button (2026-11-08), which posts to
    POST /chat/conversations/{id}/reply."""
    return _payload(
        title, _preview(body) or "Sent an image", _chat_url(conversation_id), type_,
        category="chat_message", extra={"conversation_id": conversation_id},
    )


def chat_direct_message(sender_name: str, body: str, conversation_id: int) -> dict:
    return _chat(sender_name, body, conversation_id, "chat_direct_message")


def chat_group_message(sender_name: str, body: str, conversation_id: int) -> dict:
    # A group chat is people you picked, so it rides on the Direct
    # Messages switch, not League Chat.
    return _chat(f"{sender_name} in your group chat", body, conversation_id, "chat_direct_message")


def chat_league_message(sender_name: str, body: str, conversation_id: int) -> dict:
    return _chat(f"{sender_name} in League Chat", body, conversation_id, "chat_league_message")


def chat_mention(sender_name: str, body: str, conversation_id: int) -> dict:
    return _chat(f"{sender_name} mentioned you", body, conversation_id, "chat_mention")


def bet_shared(bettor_name: str, leg_count: int) -> dict:
    """Someone you follow on League Bets shared a bet (you asked to be
    pinged, so you can tail it)."""
    what = f"a {leg_count}-leg parlay" if leg_count > 1 else "a bet"
    return _payload(f"{bettor_name} just bet", f"{bettor_name} shared {what}. Tail it or fade it.", "/bets/league", "bet_shared")


def lounge_mention(sender_name: str, body: str, room_id: int, room_name: str) -> dict:
    """Tagged in a Lounge / watch party's chat — the tap opens the room
    itself (the web's ?party=, the app's lounge-room/party-<id>), so
    being tagged pulls you into the room, not its chat history."""
    return _payload(f"{sender_name} tagged you in {room_name}", _preview(body) or "Come watch", f"/chat?party={room_id}", "chat_mention")


def watch_party_started(host_name: str, room_name: str, room_id: int, game: str | None) -> dict:
    """An open watch party just started in your league (2026-10): the tap
    opens the room, the same link a Lounge mention uses."""
    body = f"{game} is on the TV. Come watch." if game else f"{room_name} is open. Come watch."
    return _payload(f"📺 {host_name} started a watch party", body, f"/chat?party={room_id}", "watch_party_started", tag=f"party-{room_id}")


def watch_party_invite(host_name: str, room_name: str, room_id: int) -> dict:
    """Invited to a private room (2026-10)."""
    return _payload(f"📺 {host_name} invited you to watch", f"{room_name} is open. Tap to join.", f"/chat?party={room_id}", "watch_party_invite", tag=f"party-{room_id}")


def chat_reply(sender_name: str, body: str, conversation_id: int) -> dict:
    return _chat(f"{sender_name} replied to you", body, conversation_id, "chat_reply")


def draft_starting_soon(minutes: int) -> dict:
    return _payload("🏈 Draft starting soon", f"The draft starts in {minutes} minutes — get in the room.", "/draft", "draft_starting_soon")


def survivor_pick_needed(pool_name: str, week: int, hours: int, pool_id: int, entry_id: int | None = None, lock=None) -> dict:
    return _payload(
        "🛡️ Survivor pick needed",
        f"You haven't picked for week {week} in {pool_name}. Picks lock in about {hours} hour{'s' if hours != 1 else ''}.",
        f"/survivor/{pool_id}",
        "survivor_pick_needed",
        tag=f"survivor-{pool_id}-{week}",
        category="survivor_pick" if entry_id else None,
        extra={"entry_id": entry_id, **({"expires": lock.isoformat()} if lock else {})} if entry_id else None,
    )


def draft_room_open() -> dict:
    return _payload("🏈 Draft room is open", "Build your player queue now — the real draft starts in an hour.", "/draft", "draft_room_open")


def draft_live() -> dict:
    return _payload("🏈 The draft is live", "Picking has started — get in the room.", "/draft", "draft_live")


def keeper_deadline_approaching(minutes: int) -> dict:
    return _payload("⏰ Keeper picks lock soon", f"Keeper selections lock in {minutes} minutes — make your pick now if you haven't.", "/war-room", "keeper_deadline_approaching")


def join_request(who: str, league_name: str) -> dict:
    """Someone tried to bring in an ESPN/Sleeper league that's already on
    The Weekend and asked to join (2026-10-28)."""
    return _payload(
        "👋 Someone wants in",
        f"{who} tried to bring {league_name} onto The Weekend. It's already here: send them your invite from League › Invite friends.",
        "/commissioner/members",
        "join_request",
    )


def keeper_nudge(sender: str) -> dict:
    return _payload("⏰ Your keepers are due", f"{sender} is waiting on your keepers. Pick them in the War Room.", "/war-room", "keeper_nudge", tag="keeper_nudge")


def draft_on_the_clock(round_num: int, pick_number: int, seconds: int) -> dict:
    return _payload("🏈 You're on the clock", f"Round {round_num}, pick {pick_number} — you have {seconds} seconds to pick.", "/draft", "draft_on_the_clock")


def chug_url(chug_id: int | None) -> str:
    # The Chug page opens on that chug (?chug=).
    return f"/chug?chug={chug_id}" if chug_id else "/chug"


def chug_posted(owner_name: str, final_score: float, has_video: bool, chug_id: int | None = None) -> dict:
    """League-wide (notify_league — see app/queries/owner_preferences.py),
    sent to every other owner in the league once a real graded chug is
    recorded (app/routers/chug.py's upload endpoint). has_video controls
    whether the body invites people to go watch it (Recent Chugs, the
    homepage/`/chug` feed) or just reports the grade — a chug graded
    before video storage existed, or one whose upload failed, has
    nothing to watch."""
    body = f"{owner_name} just posted a {final_score:g}/10 chug"
    body += " — go watch it." if has_video else "."
    return _payload("🍺 New Chug Posted", body, chug_url(chug_id), "chug_posted")


def chug_cheered(owner_name: str, chug_id: int) -> dict:
    """To the chugger when someone cheers their chug (POST
    /chug/{id}/cheers). Tagged per chug so a run of cheers replaces
    itself instead of stacking."""
    return _payload("🍻 Cheers!", f"{owner_name} cheered your chug.", chug_url(chug_id), "chug_cheered", f"chug-cheers-{chug_id}")


def chug_record_review(owner_name: str, seconds: float, record_name: str, record_seconds: float, chug_id: int) -> dict:
    """To the league's commissioners when a chug's camera time beats the
    league record — it doesn't count until one of them watches it
    (app/domain/chug_record.py)."""
    return _payload(
        "⏱️ New chug record? Check it",
        f"{owner_name}'s chug timed {seconds:.2f}s, beating {record_name}'s {record_seconds:.2f}s record. "
        "Watch it and confirm or fix the time.",
        chug_url(chug_id), "chug_record_review", f"chug-record-{chug_id}",
    )


_TD_KIND_LABEL = {"rush_td": "Rushing TD", "rec_td": "Receiving TD", "pass_td": "Passing TD"}


def _matchup_url(matchup_id: int | None) -> str:
    # Straight to the owner's own matchup for the week — where a
    # touchdown or a lead change actually matters — falling back to My
    # Team only when there's no matchup (bye week, schedule not set).
    return f"/matchups/{matchup_id}" if matchup_id else "/team"


def _points(delta: float | None) -> str:
    return f" (+{delta:.1f} pts)" if delta and delta > 0 else ""


def fantasy_player_touchdown(
    player_name: str, team_name: str, td_kind: str | None, points_delta: float | None,
    matchup_id: int | None, on_bench: bool, tag: str,
) -> dict:
    kind = _TD_KIND_LABEL.get(td_kind or "", "Touchdown")
    if on_bench:
        return _payload(
            f"💀 {player_name} scored on your bench",
            f"{kind}{_points(points_delta)} — none of it counts for {team_name}.",
            _matchup_url(matchup_id), "fantasy_player_touchdown", tag,
        )
    return _payload(
        f"🏈 TOUCHDOWN · {player_name}",
        f"{kind}{_points(points_delta)} for {team_name}.",
        _matchup_url(matchup_id), "fantasy_player_touchdown", tag,
    )


def fantasy_red_zone(pro_team: str, player_names: list[str], matchup_id: int | None, game_id: str | None = None) -> dict:
    """Opens that game's Gamecast, where the drive is happening (a
    manager asked, 2026-11-08), falling back to the matchup when the
    game couldn't be found."""
    if len(player_names) == 1:
        who = f"{player_names[0]} is"
    elif len(player_names) == 2:
        who = f"{player_names[0]} and {player_names[1]} are"
    else:
        who = f"{', '.join(player_names[:-1])}, and {player_names[-1]} are"
    return _payload(
        f"🚨 Red Zone · {pro_team}",
        f"{who} inside the 20. Touchdown watch.",
        f"/gamecast/{game_id}" if game_id else _matchup_url(matchup_id), "fantasy_red_zone", f"red-zone-{pro_team}",
    )


def fantasy_matchup_lead_change(
    now_leading: bool, opponent_name: str, my_score: float, their_score: float, matchup_id: int,
) -> dict:
    score = f"{my_score:.1f}–{their_score:.1f}"
    if now_leading:
        return _payload(
            "📈 You took the lead",
            f"Up {score} on {opponent_name}.",
            _matchup_url(matchup_id), "fantasy_matchup_lead_change", f"lead-{matchup_id}",
        )
    return _payload(
        "📉 You lost the lead",
        f"{opponent_name} leads you {their_score:.1f}–{my_score:.1f}.",
        _matchup_url(matchup_id), "fantasy_matchup_lead_change", f"lead-{matchup_id}",
    )


# Injury alerts and player news (app/notifications/injury_events.py).
# Both open that player's card over My Team (?card=, 2026-11-10); the
# lineup is a tap back.

def player_card_url(sleeper_id: str | None) -> str:
    return f"/team?card={sleeper_id}" if sleeper_id else "/team"


def _with_detail(lead: str, detail: str | None) -> str:
    if not detail:
        return lead
    return _preview(f"{lead} {detail}" if lead else detail)


def injury_update(
    player_name: str, direction: str, status: str, previous: str | None,
    injury: str | None, detail: str | None, tag: str, sleeper_id: str | None = None,
) -> dict:
    """direction: "new", "downgrade", "upgrade", or "cleared"."""
    what = f"({injury.lower()})" if injury else ""
    if direction == "cleared":
        title = f"✅ {player_name} is off the injury report"
        lead = f"Was {previous}." if previous else ""
    elif status == "Injured Reserve":
        title = f"🚑 {player_name} placed on IR {what}".rstrip()
        lead = ""
    elif direction == "downgrade":
        title = f"⬇️ {player_name} downgraded to {status} {what}".rstrip()
        lead = f"Was {previous}." if previous else ""
    elif direction == "upgrade":
        title = f"⬆️ {player_name} upgraded to {status} {what}".rstrip()
        lead = f"Was {previous}." if previous else ""
    else:
        title = f"🩹 {player_name} listed {status} {what}".rstrip()
        lead = ""
    return _payload(title, _with_detail(lead, detail) or "Check your lineup.", player_card_url(sleeper_id), "injury_update", tag)


def player_news(player_name: str, detail: str, tag: str, sleeper_id: str | None = None) -> dict:
    return _payload(f"📰 {player_name}", _preview(detail), player_card_url(sleeper_id), "player_news", tag)


def injury_in_game(player_name: str, state: str, matchup_id: int | None, tag: str) -> dict:
    """state: one of live_injury_status's states (app/domain/live_injuries.py)."""
    titles = {
        "left": f"🩹 {player_name} left the game",
        "questionable_return": f"🩹 {player_name} questionable to return",
        "doubtful_return": f"🩹 {player_name} doubtful to return",
        "ruled_out": f"❌ {player_name} ruled out",
        "returned": f"✅ {player_name} is back in",
    }
    bodies = {
        "left": "Injured on the play.",
        "questionable_return": "Injury update from the sideline.",
        "doubtful_return": "Injury update from the sideline.",
        "ruled_out": "Out for the rest of the game.",
        "returned": "Returned to the game.",
    }
    return _payload(titles[state], bodies[state], _matchup_url(matchup_id), "injury_in_game", tag)


def held_player_updates(payloads: list[dict]) -> dict:
    """Several injury/news pushes held through quiet hours, as one."""
    body = _preview(" · ".join(p["title"] for p in payloads))
    return _payload(f"🩹 {len(payloads)} player updates overnight", body, "/team", "player_news", "held-player-updates")


def recap_url(season: int, week: int) -> str:
    return f"/seasons/{season}/weeks/{week}/recap"


def weekly_recap_live(season: int, week: int, recap_text: str) -> dict:
    """The Tuesday-flip push (app/domain/recap_release.py). The body is
    the recap's own opening line, so the notification itself is a
    teaser. `from=push` on the url is how the recap page tells a
    notification tap apart for the admin Recaps stats."""
    lines = [line.strip().lstrip("#").strip() for line in recap_text.splitlines()]
    opening = next((line for line in lines if line), "") or "The week's winners, losers and roasts are in."
    return _payload(
        f"📰 Week {week} Recap — LIVE NOW", _preview(opening), f"{recap_url(season, week)}?from=push",
        "weekly_recap", tag=f"recap-{season}-{week}",
    )


# Admin-only app-health alerts (app/notifications/admin_alerts.py) —
# sent to site admins, never to the league at large.


def admin_crash_alert(name: str, route: str, os: str, screen: str, today: int) -> dict:
    device = " ".join(p for p in (os, screen) if p) or "unknown device"
    extra = f" · {today} on this page today" if today > 1 else ""
    return _payload(
        "💥 App crash", f"{name} on {route} ({device}){extra}", "/admin/crashes", "admin_crash",
        tag=f"admin-crash-{route}",
    )


def admin_error_alert(
    explanation: dict, source: str, *, who: str | None, os: str | None, is_new: bool, fingerprint: str,
) -> dict:
    """explanation is app/error_explainer.py's plain-English read of the
    error: the push says what happened and who hit it, not the raw
    message (that's on the error's page)."""
    harmless = " (harmless)" if explanation["severity"] == "low" else ""
    title = f"🐞 {explanation['headline']}{harmless}" if is_new else f"🐞 Back again: {explanation['headline']}{harmless}"
    if source == "server":
        person = f"{who}: " if who else ""
    else:
        person = f"{who or 'A signed-out visitor'}{f' ({os})' if os else ''}: "
    body = f"{person}{explanation['what']}"
    if len(body) > _ADMIN_ERROR_BODY_LENGTH:
        body = body[:_ADMIN_ERROR_BODY_LENGTH].rstrip() + "…"
    return _payload(
        title, body, f"/admin/errors?fp={fingerprint}", "admin_error", tag=f"admin-error-{fingerprint}",
    )


def admin_health_alert(key: str, title: str, body: str, *, recovered: bool) -> dict:
    """app/notifications/health_watch.py: something on the live system
    map went wrong, or came back. Opens the map (/admin/brain in the
    app; the website sends that on to /brain)."""
    return _payload(
        f"✅ Back to normal: {title}" if recovered else f"🔴 {title}",
        body, "/admin/brain", "admin_health", tag=f"admin-health-{key}",
    )


def admin_security_alert(body: str) -> dict:
    return _payload("🛡️ Sign-in attack?", body, "/admin/security", "admin_security", tag="admin-security")


def admin_feedback_alert(submitted_by: str, message: str, has_image: bool) -> dict:
    body = _preview(message) or ("Sent a screenshot" if has_image else "")
    if has_image and message:
        body = _preview(f"{message} 📎")
    return _payload(
        f"💬 New feedback from {submitted_by}", body, "/settings?section=feedback", "admin_feedback",
    )


def admin_chat_report_alert(reporter: str, reported: str, reason: str) -> dict:
    return _payload(
        f"🚩 {reporter} reported a message", f"From {reported} · {reason}", "/admin", "admin_chat_report",
    )


def waiver_results(won: list[dict], failed: list[dict]) -> dict:
    """One push per team after the waiver run. won: [{player, dropped,
    bid}], failed: [{player, reason}]."""
    if won and not failed and len(won) == 1:
        w = won[0]
        extra = " · ".join(x for x in (f"${w['bid']}" if w["bid"] is not None else None, f"dropped {w['dropped']}" if w["dropped"] else None) if x)
        return _payload(f"✅ You got {w['player']}", extra or "Off waivers and onto your bench.", "/team", "waiver_results")
    if failed and not won and len(failed) == 1:
        f = failed[0]
        return _payload(f"❌ Waiver claim on {f['player']} failed", f["reason"], "/waivers", "waiver_results")
    title = "🧾 Waivers: " + ", ".join(x for x in (f"{len(won)} won" if won else None, f"{len(failed)} failed" if failed else None) if x)
    lines = [f"Got {w['player']}" for w in won] + [f"Missed {f['player']}" for f in failed]
    return _payload(title, _preview("; ".join(lines)), "/waivers", "waiver_results")


def matchup_final(result: str, opponent: str, mine: float, theirs: float, record: str | None, matchup_id: int) -> dict:
    """result is 'win', 'loss' or 'tie'."""
    score = f"{mine:.1f}–{theirs:.1f}"
    tail = f" · now {record}" if record else ""
    if result == "win":
        title, body = f"🏆 You beat {opponent}", f"{score}{tail}"
    elif result == "loss":
        title, body = f"{opponent} beat you", f"{score}{tail}. Next week."
    else:
        title, body = f"🤝 Tie with {opponent}", f"{score}{tail}"
    return _payload(title, body, _matchup_url(matchup_id), "matchup_final", f"final-{matchup_id}")


def playoff_halftime(label: str, leg: int, legs: int, opponent: str, mine: float, theirs: float, matchup_id: int) -> dict:
    """The end of a week that isn't the end of a playoff game (a round
    can span weeks — app/domain/playoff_game.py)."""
    left = legs - leg
    rest = "One week to go" if left == 1 else f"{left} weeks to go"
    if mine > theirs:
        title = f"📈 {label}: you lead {opponent} by {mine - theirs:.1f}"
    elif mine < theirs:
        title = f"⏱️ {label}: you trail {opponent} by {theirs - mine:.1f}"
    else:
        title = f"🤝 {label}: dead even with {opponent}"
    return _payload(title, f"{mine:.1f}–{theirs:.1f} after week {leg} of {legs}. {rest}.", _matchup_url(matchup_id), "matchup_final", f"final-{matchup_id}")


def playoff_game_final(result: str, label: str, opponent: str, mine: float, theirs: float, matchup_id: int) -> dict:
    """The last week of a multi-week playoff game, on the combined score."""
    score = f"{mine:.1f}–{theirs:.1f} combined"
    if result == "win":
        title = "🏆 Champions!" if label == "Championship" else f"🏆 You won the {label.lower()} over {opponent}"
    elif result == "loss":
        title = f"{opponent} won the {label.lower()}"
    else:
        title = f"🤝 {label} tied with {opponent}"
    return _payload(title, score, _matchup_url(matchup_id), "matchup_final", f"final-{matchup_id}")


def pregame_starter_out(player_name: str, status: str, kickoff: str, matchup_id: int | None, tag: str) -> dict:
    return _payload(
        f"🚨 {player_name} is {status} — he's in your lineup",
        f"Kickoff {kickoff}. Swap him before his game locks.",
        "/team", "pregame_lineup", tag,
    )


# The playoff push (2026-12-02): no scenarios in the push itself, just a
# line for where the team stands; the tap opens the league's full Playoff
# Picture. Several lines per mood so a league doesn't all get the same one.
_PLAYOFF_PUSH = {
    "control": ("Win and you're in", [
        "No math. No help. No excuses. Every team's scenarios are in the playoff picture.",
        "Simple as it gets: win your game. Here's what it means for everyone else.",
        "Your fate, your lineup. Maybe double-check it for guys on bye.",
    ]),
    "help": ("It's complicated", [
        "You'll need a win, some help and maybe a few decimals. Here's the whole playoff picture.",
        "Time to become a fan of teams you can't stand. See who you need.",
        "Somebody else's lineup is now your problem too. The full playoff picture is in.",
    ]),
    "seed": ("You're in. Now take the top spot.", [
        "The playoff spot's yours. The rest is up for grabs. See what it takes.",
        "In is in. First is better. Here's every team's scenarios.",
    ]),
    "bye": ("You're in. Now go get the bye.", [
        "A week off sounds nice this time of year. See what it takes.",
        "In is in. A bye is better. Here's every team's scenarios.",
    ]),
    "locked": ("Feet up. You're in.", [
        "Grab a drink and watch everyone else sweat. The full playoff picture is in.",
        "Nothing left to prove this week. Enjoy the chaos below you.",
    ]),
    "out": ("Spoiler season", [
        "You can't make the playoffs, but you can still ruin someone's. See whose hopes run through you.",
        "Season's over. Grudges aren't. Here's who you can knock out.",
        "No playoffs, but full veto power. The whole playoff picture is in.",
    ]),
}


def playoff_mood(status: str, lines: list[str]) -> str:
    """Where a team stands this week, from app/domain/playoff_scenarios.py's
    lines: "control" (a win does it), "help", "bye" or "seed" (in, chasing
    a bye or the 1 seed), "locked" or "out"."""
    if status == "eliminated":
        return "out"
    open_lines = [l for l in lines if not l.startswith(("Clinched", "Locked"))]
    if status == "clinched" or not any(l.startswith("Clinches") for l in open_lines):
        return "locked" if status == "clinched" or any(l.startswith(("Clinched", "Locked")) for l in lines) else "help"
    if len(open_lines) < len(lines):
        return "bye" if any("first-round bye" in l for l in open_lines) else "seed"
    # A win does it on its own: "…with a win" alone or before ", or with
    # a loss if…", not "…with a win if…".
    first = open_lines[0]
    sure = ("Clinches a playoff spot with a win", "Clinches a playoff spot this week")
    return "control" if any(first == x or first.startswith(x + ",") for x in sure) else "help"


def playoff_push(week: int, last_week: bool, mood: str, pick: int, token: str, league_id: int) -> dict:
    """The playoff push (POST /admin/notifications/playoff-scenarios): a
    title and a line for the team's mood, opening the league's full
    Playoff Picture (a standings share link, built live)."""
    title, lines = _PLAYOFF_PUSH[mood]
    if not last_week and mood == "control":
        title = f"Week {week}: win and you're in"
    body = lines[pick % len(lines)]
    # The league's standings link, not /playoff-picture directly: an app
    # build without that screen still opens the link (Standings).
    return _payload(title, body, f"/s/{token}?full=1", "playoff_scenarios", f"playoff-scenarios-{league_id}-{week}")


def correction(title: str, body: str, url: str, type_: str, tag: str | None) -> dict:
    """Takes back a push that was wrong (POST /admin/notifications/correct).
    The same tag replaces the wrong one on the lock screen and in the inbox."""
    return _payload(title, body, url, type_, tag)


def _chugs(n: int) -> str:
    return f"{n} chug" if n == 1 else f"{n} chugs"


def _names_list(names: list[str]) -> str:
    if len(names) > 3:
        names = names[:2] + [f"{len(names) - 2} more"]
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + f" and {names[-1]}"


def chugs_owed(week: int, owed: int, names: list[str], balance: int, tag: str) -> dict:
    """The week's chug rule, settled (app/notifications/chug_alerts.py):
    every starter at 0 or less earned one."""
    who = f"{_names_list(names)} scored 0 or less" if names else "Starters scored 0 or less"
    total = f" You owe {balance} in all." if balance > owed else ""
    return _payload(
        f"🍺 You owe {_chugs(owed)} from Week {week}",
        f"{who}.{total} Post by Monday night kickoff or it doubles.",
        "/chug", "chug_owed", tag,
    )


def chug_deadline_soon(owed: int, kickoff: str, deadline: datetime.datetime, tag: str) -> dict:
    return _payload(
        f"⏰ {_chugs(owed)} due by kickoff tonight",
        f"Post by {kickoff} or it doubles to {owed * 2}.",
        "/chug", "chug_deadline", tag, extra={"expires": deadline.isoformat()},
    )


def chug_settled(action: str, owed_before: int, owed_after: int, fine: int, tag: str) -> dict:
    if action == "fined":
        return _payload(
            f"💸 Your {_chugs(owed_before)} became a ${fine} fine",
            "Third deadline missed in a row. A chug can't pay a fine down; settle it with your commissioner.",
            "/chug", "chug_settled", tag,
        )
    return _payload(
        f"🍺 Your {_chugs(owed_before)} doubled to {owed_after}",
        "The Monday night deadline passed. Post a chug to start paying it down.",
        "/chug", "chug_settled", tag,
    )


def inactive_starter(player_name: str, kickoff: str, tag: str) -> dict:
    return _payload(
        f"🚫 {player_name} is INACTIVE",
        f"He's in your lineup and won't play — kickoff {kickoff}. Swap him now.",
        "/team", "inactive_starter", tag,
    )


def inactives_digest(label: str, players: list[dict], starting: set[str], tag: str, expires: str) -> dict:
    """Everyone's roundup of the big names sitting out a game window
    (app/notifications/inactives.py, 2026-11-29). `players` are
    {sleeper_player_id, full_name, position, pro_team}, biggest first;
    a recipient's own starters are marked."""
    lines = [
        f"• {p['full_name']} ({' '.join(x for x in (p['pro_team'], p['position']) if x)})"
        + (" · your starter" if p["sleeper_player_id"] in starting else "")
        for p in players[:DIGEST_LINES]
    ]
    if len(players) > DIGEST_LINES:
        lines.append(f"+{len(players) - DIGEST_LINES} more")
    return _payload(f"🏈 {label} inactives", "\n".join(lines), "/team", "inactives_digest", tag, extra={"expires": expires})


DIGEST_LINES = 6


def close_game(title: str, body: str, matchup_id: int) -> dict:
    return _payload(title, body, _matchup_url(matchup_id), "close_game", f"close-{matchup_id}")


def punishment_wheel_result(season: int, text: str) -> dict:
    return _payload(
        "🎡 The wheel has spoken",
        f"{season}'s league loser will: {text}",
        "/punishment-wheel", "punishment_wheel", f"wheel-{season}",
    )


def commish_lineup_note(note: str) -> dict:
    """The commissioner changed your lineup for you (Commissioner → Fix
    a lineup), with their note."""
    return _payload("🛠️ Your commissioner changed your lineup", _preview(note), "/team", "commish_lineup")


def _trade_tag(trade_id: int) -> str:
    return f"trade-{trade_id}"


def _trade_url(trade_id: int) -> str:
    # Opens the one trade (the app's trade/[id], the web's ?trade=).
    return f"/trades?trade={trade_id}"


def trade_offer(from_team: str, summary: str, trade_id: int) -> dict:
    return _payload(
        f"🤝 Trade offer from {from_team}", summary, _trade_url(trade_id), "trade", _trade_tag(trade_id),
        category="trade_offer", extra={"trade_id": trade_id},
    )


def trade_block_listed(team_name: str, player_names: list[str], team_id: int) -> dict:
    """An owner put players on the trade block (2026-10-23). Tagged per
    team, so listing a few in a row replaces one notification that names
    them all instead of stacking up."""
    names = player_names[0] if len(player_names) == 1 else f"{', '.join(player_names[:-1])} and {player_names[-1]}"
    return _payload(
        f"📣 {team_name} is shopping {names}",
        "On the trade block. Open Trades to make an offer.",
        "/trades",
        "trade",
        tag=f"trade-block-{team_id}",
    )


def trade_update(title: str, body: str, trade_id: int) -> dict:
    """Every later step of a trade (accepted, under review, vetoed,
    processed…) — same tag, so each replaces the last on the lock screen."""
    return _payload(title, body, _trade_url(trade_id), "trade", _trade_tag(trade_id))


def guillotine_cut(team_name: str, week: int, points: float, survivors: int) -> dict:
    """A guillotine league's weekly cut (league formats, 2026-10)."""
    tail = "and wins the league" if survivors == 1 else f"{survivors} teams left"
    return _payload(
        f"🪓 {team_name} got the chop",
        f"Lowest score in Week {week} ({points:.1f}). Their players just hit waivers — {tail}.",
        "/standings",
        "guillotine_cut",
        tag=f"guillotine-{week}",
    )


def friend_request(name: str, user_id: int) -> dict:
    """Someone sent you a friend request (friends, 2026-10-26)."""
    return _payload(
        f"👋 {name} wants to be friends", "Open Friends to accept.", "/friends", "friend", tag=f"friend-{user_id}",
        category="friend_request", extra={"user_id": user_id},
    )


def friend_accepted(name: str, user_id: int) -> dict:
    """Someone accepted your friend request."""
    return _payload(
        f"🤝 You and {name} are friends", "Invite them to your next Lounge.", "/friends", "friend", tag=f"friend-{user_id}"
    )


def lounge_invite(host_name: str, room_name: str, slug: str) -> dict:
    """A friend invited you to their Lounge room. No password needed."""
    return _payload(
        f"🍻 {host_name} invited you to their Lounge",
        f"“{room_name}” · tap to jump in, no password needed.",
        f"/lounge/{slug}",
        "lounge",
        tag=f"lounge-{slug}",
    )
