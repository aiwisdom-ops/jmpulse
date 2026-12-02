"""RFC 9457 problem+json errors with a machine-readable `code` (PRD §8)."""
from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

PROBLEM = "application/problem+json"


class ApiError(Exception):
    def __init__(self, status: int, code: str, detail: str, **extra: Any):
        self.status, self.code, self.detail, self.extra = status, code, detail, extra
        super().__init__(detail)


def bad_request(detail: str, code: str = "VALIDATION", **extra) -> ApiError:
    return ApiError(400, code, detail, **extra)


def forbidden(detail: str = "You don't have access to this.", code: str = "FORBIDDEN") -> ApiError:
    return ApiError(403, code, detail)


def not_found(what: str = "Record") -> ApiError:
    return ApiError(404, "NOT_FOUND", f"{what} not found.")


def conflict(detail: str, code: str, **extra) -> ApiError:
    return ApiError(409, code, detail, **extra)


_TITLES = {400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict",
           412: "Precondition Failed", 422: "Unprocessable Content", 423: "Locked", 428: "Precondition Required",
           429: "Too Many Requests", 500: "Internal Server Error"}


def _problem(status: int, code: str, detail: str, request: Request, **extra) -> JSONResponse:
    body = {"type": f"https://pulse.jmbenefits.com/problems/{code.lower()}", "title": _TITLES.get(status, "Error"),
            "status": status, "detail": detail, "code": code,
            "instance": str(request.url.path), "requestId": getattr(request.state, "request_id", None)}
    body.update(extra)
    return JSONResponse(body, status_code=status, media_type=PROBLEM)


def install(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(request: Request, exc: ApiError):
        return _problem(exc.status, exc.code, exc.detail, request, **exc.extra)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError):
        errs = exc.errors()
        first = errs[0] if errs else {}
        loc = ".".join(str(p) for p in first.get("loc", []) if p not in ("body", "query", "path"))
        detail = f"{loc}: {first.get('msg')}" if loc else str(first.get("msg", "Invalid request"))
        return _problem(422, "VALIDATION", detail, request,
                        errors=[{"loc": e.get("loc"), "msg": e.get("msg")} for e in errs])

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException):
        code = {401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}.get(exc.status_code, "HTTP_ERROR")
        return _problem(exc.status_code, code, str(exc.detail), request)
