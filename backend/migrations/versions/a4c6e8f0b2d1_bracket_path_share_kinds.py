"""Share links: the bracket and a team's playoff scenarios

The bracket as a CFP projection graphic and a team's scenario guide (or
one path of it) share as card links (2026-12-01).

Revision ID: a4c6e8f0b2d1
Revises: c7e2a9f4b1d8
Create Date: 2026-12-01
"""
from alembic import op

revision = "a4c6e8f0b2d1"
down_revision = "c7e2a9f4b1d8"
branch_labels = None
depends_on = None

_BEFORE = "'matchup', 'recap', 'standings', 'power', 'awards', 'champion', 'season_awards', 'chug', 'bet', 'trade', 'wheel', 'invite', 'player', 'whatif', 'survivor'"
_ALL = _BEFORE + ", 'bracket', 'path'"


def upgrade() -> None:
    op.execute("ALTER TABLE share_links DROP CONSTRAINT share_links_kind_check")
    op.execute(f"ALTER TABLE share_links ADD CONSTRAINT share_links_kind_check CHECK (kind IN ({_ALL}))")


def downgrade() -> None:
    op.execute(f"DELETE FROM share_links WHERE kind NOT IN ({_BEFORE})")
    op.execute("ALTER TABLE share_links DROP CONSTRAINT share_links_kind_check")
    op.execute(f"ALTER TABLE share_links ADD CONSTRAINT share_links_kind_check CHECK (kind IN ({_BEFORE}))")
