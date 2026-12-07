"""Carriers and their products (Management > Carriers & Products)."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import Ctx, admin_only, audit, bump, check_version, current, etag, if_match, snapshot
from ..errors import bad_request, conflict, not_found
from ..models import Carrier, CarrierProduct

router = APIRouter(tags=["carriers"])


def _product(p: CarrierProduct) -> dict:
    return {"id": str(p.id), "carrierId": str(p.carrier_id), "name": p.name, "version": p.version}


def _products(db: Session, carrier_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[CarrierProduct]]:
    out: dict[uuid.UUID, list[CarrierProduct]] = {c: [] for c in carrier_ids}
    if carrier_ids:
        q = (select(CarrierProduct).where(CarrierProduct.carrier_id.in_(carrier_ids), CarrierProduct.deleted_at.is_(None))
             .order_by(func.lower(CarrierProduct.name)))
        for p in db.scalars(q):
            out[p.carrier_id].append(p)
    return out


def _carrier_payload(c: Carrier, products: list[CarrierProduct]) -> dict:
    return {"id": str(c.id), "name": c.name, "version": c.version, "products": [_product(p) for p in products]}


def _carrier(db: Session, cid: uuid.UUID) -> Carrier:
    c = db.get(Carrier, cid)
    if not c or c.deleted_at is not None:
        raise not_found("Carrier")
    return c


def _get_product(db: Session, pid: uuid.UUID) -> CarrierProduct:
    p = db.get(CarrierProduct, pid)
    if not p or p.deleted_at is not None:
        raise not_found("Product")
    return p


def _clean(name: str | None, what: str) -> str:
    n = " ".join((name or "").split())
    if not n:
        raise bad_request(f"Enter a {what} name.")
    return n


@router.get("/carriers")
def list_carriers(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """Every carrier with its products, both sorted by name."""
    rows = list(db.scalars(select(Carrier).where(Carrier.deleted_at.is_(None)).order_by(func.lower(Carrier.name))))
    prods = _products(db, [c.id for c in rows])
    return {"items": [_carrier_payload(c, prods[c.id]) for c in rows]}


class NameIn(BaseModel):
    name: str = Field(max_length=100)


def _check_carrier_name(db: Session, name: str, exclude: uuid.UUID | None = None) -> None:
    q = select(Carrier.id).where(Carrier.deleted_at.is_(None), func.lower(Carrier.name) == name.lower())
    if exclude:
        q = q.where(Carrier.id != exclude)
    if db.scalar(q):
        raise conflict(f"A carrier named {name} already exists.", "CARRIER_NAME_TAKEN")


def _check_product_name(db: Session, carrier: Carrier, name: str, exclude: uuid.UUID | None = None) -> None:
    q = select(CarrierProduct.id).where(CarrierProduct.deleted_at.is_(None), CarrierProduct.carrier_id == carrier.id,
                                        func.lower(CarrierProduct.name) == name.lower())
    if exclude:
        q = q.where(CarrierProduct.id != exclude)
    if db.scalar(q):
        raise conflict(f"{carrier.name} already has a product named {name}.", "PRODUCT_NAME_TAKEN")


@router.post("/carriers", status_code=201)
def create_carrier(body: NameIn, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    name = _clean(body.name, "carrier")
    _check_carrier_name(db, name)
    c = Carrier(name=name, created_by=ctx.id, updated_by=ctx.id)
    db.add(c)
    db.flush()
    audit(db, ctx, "create", "carrier", c.id, after={"name": name})
    return _carrier_payload(c, [])


@router.patch("/carriers/{cid}")
def patch_carrier(cid: uuid.UUID, body: NameIn, response: Response, version: int | None = Depends(if_match),
                  ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    c = _carrier(db, cid)
    check_version(c, version)
    name = _clean(body.name, "carrier")
    _check_carrier_name(db, name, exclude=c.id)
    before = snapshot(c, ("name",))
    c.name = name
    bump(c, ctx.id)
    audit(db, ctx, "update", "carrier", c.id, before, {"name": name})
    db.flush()
    etag(response, c)
    return _carrier_payload(c, _products(db, [c.id])[c.id])


@router.delete("/carriers/{cid}")
def delete_carrier(cid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                   db: Session = Depends(get_db)):
    """Removes the carrier and all of its products."""
    c = _carrier(db, cid)
    check_version(c, version)
    now = clock.now()
    for p in _products(db, [c.id])[c.id]:
        p.deleted_at = now
        bump(p, ctx.id)
    c.deleted_at = now
    bump(c, ctx.id)
    audit(db, ctx, "delete", "carrier", c.id, before={"name": c.name})
    return {"ok": True}


@router.post("/carriers/{cid}/products", status_code=201)
def create_product(cid: uuid.UUID, body: NameIn, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    c = _carrier(db, cid)
    name = _clean(body.name, "product")
    _check_product_name(db, c, name)
    p = CarrierProduct(carrier_id=c.id, name=name, created_by=ctx.id, updated_by=ctx.id)
    db.add(p)
    db.flush()
    audit(db, ctx, "create", "carrier_product", p.id, after={"carrier": c.name, "name": name})
    return _product(p)


@router.patch("/carrier-products/{pid}")
def patch_product(pid: uuid.UUID, body: NameIn, response: Response, version: int | None = Depends(if_match),
                  ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    p = _get_product(db, pid)
    check_version(p, version)
    c = _carrier(db, p.carrier_id)
    name = _clean(body.name, "product")
    _check_product_name(db, c, name, exclude=p.id)
    before = snapshot(p, ("name",))
    p.name = name
    bump(p, ctx.id)
    audit(db, ctx, "update", "carrier_product", p.id, before, {"name": name})
    db.flush()
    etag(response, p)
    return _product(p)


@router.delete("/carrier-products/{pid}")
def delete_product(pid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                   db: Session = Depends(get_db)):
    p = _get_product(db, pid)
    check_version(p, version)
    p.deleted_at = clock.now()
    bump(p, ctx.id)
    audit(db, ctx, "delete", "carrier_product", p.id, before={"name": p.name})
    return {"ok": True}
