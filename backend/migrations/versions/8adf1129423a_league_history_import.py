"""League history imported from ESPN and Sleeper: drafts and roster moves

Season analytics (2026-12-07) needs every league's draft and roster moves.
A league played in this app records its own (draft_picks,
roster_transactions, trades); a league connected to ESPN or Sleeper, and
the seasons a league played on ESPN before this app, only had their
scores and weekly lineups. These two tables hold that history as the
source reports it.

Kept apart from the app's own tables on purpose: draft_picks drives the
draft room and keeper costs, and roster_transactions drives the activity
feed, Trending and the Great White Buffalo award. Backfilling years of
history into those would change features nobody asked to change, and
connected leagues already log moves there from roster diffs ('sync').

Each import replaces one (league, season, provider) wholesale, so
running it again is safe.

Revision ID: 8adf1129423a
Revises: a4c6e8f0b2d1
Create Date: 2026-12-07
"""
from alembic import op

revision = "8adf1129423a"
down_revision = "a4c6e8f0b2d1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE history_draft_picks (
            id                 SERIAL PRIMARY KEY,
            league_id          INTEGER NOT NULL REFERENCES leagues(id),
            season             INTEGER NOT NULL,
            provider           TEXT NOT NULL CHECK (provider IN ('espn', 'sleeper')),
            team_id            INTEGER NOT NULL REFERENCES teams_by_season(id),
            pick_number        INTEGER NOT NULL,
            round              INTEGER NOT NULL,
            round_pick         INTEGER NOT NULL,
            player_key         TEXT NOT NULL,
            sleeper_player_id  TEXT REFERENCES players(sleeper_player_id),
            player_name        TEXT,
            position           TEXT,
            is_keeper          BOOLEAN NOT NULL DEFAULT FALSE,
            price              INTEGER CHECK (price >= 0),
            imported_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (league_id, season, pick_number)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE history_moves (
            id                 SERIAL PRIMARY KEY,
            league_id          INTEGER NOT NULL REFERENCES leagues(id),
            season             INTEGER NOT NULL,
            provider           TEXT NOT NULL CHECK (provider IN ('espn', 'sleeper')),
            week               INTEGER NOT NULL,
            team_id            INTEGER NOT NULL REFERENCES teams_by_season(id),
            kind               TEXT NOT NULL CHECK (kind IN ('add', 'drop', 'trade_in', 'trade_out')),
            via                TEXT NOT NULL CHECK (via IN ('waiver', 'free_agent', 'trade', 'commissioner', 'drop')),
            player_key         TEXT NOT NULL,
            sleeper_player_id  TEXT REFERENCES players(sleeper_player_id),
            player_name        TEXT,
            position           TEXT,
            bid                INTEGER CHECK (bid >= 0),
            partner_team_id    INTEGER REFERENCES teams_by_season(id),
            occurred_at        TIMESTAMPTZ,
            source_id          TEXT NOT NULL,
            imported_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (league_id, season, provider, source_id, kind, player_key)
        )
        """
    )
    op.execute("CREATE INDEX history_moves_by_team ON history_moves (league_id, season, team_id, week)")


def downgrade() -> None:
    op.execute("DROP TABLE history_moves")
    op.execute("DROP TABLE history_draft_picks")
