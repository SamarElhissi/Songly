from fastapi import APIRouter, Request
from pydantic import BaseModel
from sqlmodel import func, select

from songcraft.models import Song, SongStatus

router = APIRouter(tags=["stats"])


class StatsRead(BaseModel):
    song_count: int
    completed_count: int


@router.get("/stats", response_model=StatsRead)
def get_stats(request: Request) -> StatsRead:
    with request.app.state.db.session() as session:
        song_count = session.exec(select(func.count()).select_from(Song)).one()
        completed_count = session.exec(
            select(func.count())
            .select_from(Song)
            .where(Song.status == SongStatus.completed.value)
        ).one()
    return StatsRead(song_count=int(song_count), completed_count=int(completed_count))
