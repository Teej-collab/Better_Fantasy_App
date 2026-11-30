"""chug record review

A chug whose camera time beats the league record waits for the
commissioner before it counts (2026-11-30, Niko's report: chugs kept
"breaking his record" that the camera had timed wrong — a pour, or a
start cut seconds late). record_review is NULL for an ordinary chug,
'pending' while it waits, 'confirmed' once the commissioner signs off,
'rejected' when their fixed time no longer beats the record.
analyzer_seconds keeps the camera's own time whenever the commissioner
(or a hand-checked correction) replaces chug_time_seconds.

Revision ID: c7e2a9f4b1d8
Revises: d2e4f6a8b0c1
Create Date: 2026-11-30
"""
from typing import Sequence, Union

from alembic import op

revision: str = "c7e2a9f4b1d8"
down_revision: Union[str, None] = "d2e4f6a8b0c1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE chug_scores
            ADD COLUMN record_review TEXT CHECK (record_review IN ('pending', 'confirmed', 'rejected')),
            ADD COLUMN record_reviewed_by_user_id INTEGER,
            ADD COLUMN record_reviewed_at TIMESTAMPTZ,
            ADD COLUMN analyzer_seconds NUMERIC
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE chug_scores
            DROP COLUMN record_review,
            DROP COLUMN record_reviewed_by_user_id,
            DROP COLUMN record_reviewed_at,
            DROP COLUMN analyzer_seconds
        """
    )
