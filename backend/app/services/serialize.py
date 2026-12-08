"""Entity → JSON (camelCase) shapes shared by routers. Ids, never names, are the references (REQ-DATA-01)."""
from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal
from typing import Any

from .. import models as M
from ..security import mask_ssn4


def iso(v: Any) -> Any:
    if isinstance(v, (date, datetime)):
        return v.isoformat()
    if isinstance(v, time):
        return v.strftime("%H:%M")
    if isinstance(v, Decimal):
        return float(v)
    return v


def sid(v) -> str | None:
    return str(v) if v is not None else None


def region(r: M.Region) -> dict:
    return {"id": sid(r.id), "code": r.code, "name": r.name, "version": r.version}


def team(t: M.Team) -> dict:
    return {"id": sid(t.id), "name": t.name, "regionIds": [sid(i) for i in t.region_ids],
            "regions": [region(r) for r in t.regions], "regionName": t.region_names or None, "version": t.version}


def user(u: M.User, password_status: str | None = None, private: bool = False) -> dict:
    """private=True adds the agent's licensing and contact details (admins, and the user themself)."""
    d = {"id": sid(u.id), "name": u.name, "email": u.email, "role": u.role, "teamId": sid(u.team_id),
         "teamName": u.team.name if u.team else None,
         "regionIds": [sid(i) for i in u.region_ids], "regionName": u.region_names or None,
         "status": u.status, "startDate": iso(u.start_date), "employeeCode": u.employee_code,
         "defaultWeeklyApvGoal": float(u.default_weekly_apv_goal) if u.default_weekly_apv_goal is not None else None,
         "createdAt": iso(u.created_at), "version": u.version}
    if password_status is not None:
        d["passwordStatus"] = password_status
    if private:
        d["details"] = {
            "chubbWritingNumber": u.chubb_writing_number, "nlgWritingNumber": u.nlg_writing_number,
            "fl215LicenseNumber": u.fl_215_license_number, "npn": u.npn, "cellPhone": u.cell_phone,
            "address": {"line1": u.address_line1, "line2": u.address_line2, "city": u.city, "state": u.state,
                        "zip": u.zip},
            "ltcCertificateNumber": u.ltc_certificate_number,
        }
    return d


def user_ref(u: M.User | None) -> dict | None:
    if not u:
        return None
    return {"id": sid(u.id), "name": u.name, "role": u.role, "teamId": sid(u.team_id)}


def pda_format(f: M.PdaFormat) -> dict:
    return {"id": sid(f.id), "code": f.code, "layoutKey": f.layout_key, "title": f.title,
            "defaultFrequency": f.default_frequency, "allows20Pay": f.allows_20_pay, "isPending": f.is_pending,
            "employerLabel": f.employer_label, "siteLabel": f.site_label, "carrierLabel": f.carrier_label,
            "products": [{"id": sid(p.id), "name": p.name} for p in f.products if p.is_active]}


def account(a: M.Account, location_count: int | None = None) -> dict:
    d = {"id": sid(a.id), "name": a.name, "type": a.type, "regionId": sid(a.region_id), "regionName": a.region.name,
         "pdaFormatId": sid(a.pda_format_id), "pdaFormat": a.pda_format.code, "status": a.status, "version": a.version}
    if location_count is not None:
        d["locationCount"] = location_count
    return d


def assignment(la: M.LocationAssignment | None, users: dict | None = None) -> dict | None:
    if la is None:
        return None
    users = users or {}
    return {"id": sid(la.id), "locationId": sid(la.location_id),
            "primaryAgentId": sid(la.primary_agent_id), "secondaryAgentId": sid(la.secondary_agent_id),
            "primaryAgentName": getattr(users.get(la.primary_agent_id), "name", None),
            "secondaryAgentName": getattr(users.get(la.secondary_agent_id), "name", None),
            "startDate": iso(la.start_date), "endDate": iso(la.end_date),
            "targetAp": iso(la.target_ap), "targetEnrollments": la.target_enrollments, "notes": la.notes,
            "isCurrent": la.is_current, "version": la.version}


def location(l: M.Location, current: M.LocationAssignment | None = None, users: dict | None = None) -> dict:
    return {"id": sid(l.id), "name": l.name, "accountId": sid(l.account_id), "accountName": l.account.name,
            "accountStatus": l.account.status, "pdaFormat": l.account.pda_format.code,
            "regionId": sid(l.region_id), "regionName": l.region.name, "status": l.status,
            "address": l.address, "contactName": l.contact_name, "contactPhone": l.contact_phone,
            "contactEmail": l.contact_email, "locationStatus": l.location_status, "locationNotes": l.location_notes,
            "externalRef": l.external_ref, "districtZone": l.district_zone, "totalStaff": l.total_staff,
            "assignment": assignment(current, users), "updatedAt": iso(l.updated_at), "version": l.version}


def entry(e: M.ActivityEntry, agent_name: str | None = None) -> dict:
    d = e.details
    return {
        "id": sid(e.id), "date": iso(e.entry_date), "agentId": sid(e.agent_id), "agentName": agent_name,
        "accountId": sid(e.account_id), "accountName": e.location.account.name if e.location else None,
        "locationId": sid(e.location_id), "locationName": e.location.name if e.location else None,
        "pdaFormat": e.pda_format.code, "accountKind": e.account_kind, "meetingMode": e.meeting_mode,
        "employeeName": e.employee_name, "employeeDob": iso(e.employee_dob), "employeeEmail": e.employee_email,
        "employeeCell": e.employee_cell, "status": e.status, "carrier": e.carrier,
        "deductionFrequency": e.deduction_frequency, "deductionAmount": iso(e.deduction_amount),
        "totalAp": float(e.total_ap or 0), "referralCount": e.referral_count, "notes": e.notes,
        "pda": None if d is None else {
            "employeeExtId": d.employee_ext_id, "ssnLast4": mask_ssn4(bool(d.ssn_last4_enc)),
            "employerGroupNumber": d.employer_group_number, "pdaRegion": d.pda_region,
            "deductionStartDate": iso(d.deduction_start_date), "union": d.union_name, "pdaDate": iso(d.pda_date),
            "pdaStatus": d.pda_status, "signatureDate": iso(d.signature_date)},
        "productLines": [{"carrierProductId": sid(p.carrier_product_id), "carrier": p.carrier_name,
                          "product": p.product_name, "currentDeduction": float(p.current_deduction),
                          "changeDeduction": float(p.change_deduction),
                          "total": float(p.current_deduction + p.change_deduction)} for p in e.carrier_lines],
        "products": [{"productId": sid(p.product_id), "product": p.product.name,
                      "currentDeduction": float(p.current_deduction), "changeDeduction": float(p.change_deduction),
                      "total": float(p.current_deduction + p.change_deduction)} for p in e.product_lines],
        "referrals": [referral(r) for r in e.referrals if r.deleted_at is None],
        "createdAt": iso(e.created_at), "updatedAt": iso(e.updated_at), "version": e.version,
        "cancelled": e.cancelled_at is not None, "cancelledAt": iso(e.cancelled_at), "cancelReason": e.cancel_reason,
    }


def referral(r: M.Referral) -> dict:
    return {"id": sid(r.id), "entryId": sid(r.entry_id), "agentId": sid(r.agent_id), "type": r.type, "name": r.name,
            "contact": r.contact, "status": r.status, "createdAt": iso(r.created_at), "version": r.version}


def follow_up(f: M.FollowUp, entry_date: date | None = None) -> dict:
    return {"id": sid(f.id), "entryId": sid(f.entry_id), "agentId": sid(f.agent_id), "employeeName": f.employee_name,
            "locationId": sid(f.location_id), "locationName": f.location.name, "accountName": f.location.account.name,
            "status": f.status, "notes": f.notes, "date": iso(entry_date), "createdAt": iso(f.created_at),
            "version": f.version}


def prospect(p: M.Prospect, owner: M.User | None = None) -> dict:
    return {"id": sid(p.id), "agentId": sid(p.agent_id), "agentName": owner.name if owner else None,
            "business": p.business, "employees": p.employees, "contactName": p.contact_name,
            "contactTitle": p.contact_title, "phone": p.phone, "email": p.email, "location": p.location,
            "paymentMethod": p.payment_method, "status": p.status, "notes": p.notes,
            "reviewStatus": p.review_status, "reviewedAt": iso(p.reviewed_at), "reviewNote": p.review_note,
            "locationId": sid(p.location_id), "createdAt": iso(p.created_at),
            "updatedAt": iso(p.updated_at), "version": p.version}


def config(c: M.ConfigSetting) -> dict:
    return {"id": sid(c.id), "key": c.key, "value": c.value, "description": c.description, "isSystem": c.is_system,
            "valueType": c.value_type, "version": c.version}
