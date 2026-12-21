from fastapi import APIRouter
from pydantic import BaseModel

from songcraft.version import APP_NAME, APP_VERSION

router = APIRouter(tags=["version"])


class VersionRead(BaseModel):
    name: str
    version: str


@router.get("/version", response_model=VersionRead)
def get_version() -> VersionRead:
    return VersionRead(name=APP_NAME, version=APP_VERSION)
