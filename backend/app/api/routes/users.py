"""User self-management routes: view/update own profile, change password.

Every route here depends on ``CurrentUser``, so a user can only ever read or
modify their own record (per-user isolation, SRS 2.4.7).
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, status

from app.api.deps import CurrentUser, DbSession
from app.crud import user as user_crud
from app.schemas.user import PasswordChange, UserRead, UserUpdate

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/me", response_model=UserRead, summary="View own profile")
def get_my_profile(current_user: CurrentUser) -> UserRead:
    return UserRead.model_validate(current_user)


@router.patch("/me", response_model=UserRead, summary="Update own name")
def update_my_profile(
    data: UserUpdate, current_user: CurrentUser, db: DbSession
) -> UserRead:
    user = user_crud.update_name(db, current_user, data.name)
    return UserRead.model_validate(user)


@router.post(
    "/me/change-password",
    status_code=status.HTTP_200_OK,
    summary="Change own password",
)
def change_my_password(
    data: PasswordChange, current_user: CurrentUser, db: DbSession
) -> dict[str, str]:
    """Verify the current password, then set the new one.

    Returns ``400`` if the current password is incorrect.
    """
    ok = user_crud.change_password(
        db, current_user, data.current_password, data.new_password
    )
    if not ok:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )
    return {"detail": "Password updated successfully."}
