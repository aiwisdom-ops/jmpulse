"""Passwords (Argon2id), opaque session tokens and field-level encryption for PII."""
from __future__ import annotations

import base64
import hashlib
import secrets

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from cryptography.fernet import Fernet, InvalidToken

from .config import get_settings

_ph = PasswordHasher()  # argon2-cffi defaults to Argon2id


def hash_password(pw: str) -> str:
    return _ph.hash(pw)


def verify_password(pw_hash: str | None, pw: str) -> bool:
    if not pw_hash:
        return False
    try:
        return _ph.verify(pw_hash, pw)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


# A fixed hash used to equalise timing when the email does not exist.
_DUMMY_HASH = _ph.hash("not-a-real-password-0")


def burn_time(pw: str) -> None:
    verify_password(_DUMMY_HASH, pw)


def new_session_token() -> tuple[str, str]:
    """Returns (token for the cookie, sha256 hex for the database)."""
    token = secrets.token_urlsafe(32)
    return token, token_hash(token)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _fernet() -> Fernet:
    raw = get_settings().field_encryption_key
    try:
        return Fernet(raw.encode())
    except (ValueError, TypeError):
        # Derive a valid key from an arbitrary secret (dev convenience; production supplies a real Fernet key).
        return Fernet(base64.urlsafe_b64encode(hashlib.sha256(raw.encode()).digest()))


def encrypt_field(value: str | None) -> bytes | None:
    if not value:
        return None
    return _fernet().encrypt(value.encode())


def decrypt_field(blob: bytes | None) -> str | None:
    if not blob:
        return None
    try:
        return _fernet().decrypt(bytes(blob)).decode()
    except InvalidToken:
        return None


def mask_ssn4(has_value: bool) -> str | None:
    """SSN last 4 is never returned in clear: every UI and export shows the mask only."""
    return "•••• ••• ••••" if has_value else None
