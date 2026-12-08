"""SQLAlchemy ORM mapping of database/schema.sql (the SQL file is the source of truth for DDL)."""
from __future__ import annotations

import uuid
from datetime import date, datetime, time
from decimal import Decimal

from sqlalchemy import (
    Boolean, Column, Date, DateTime, ForeignKey, Integer, LargeBinary, Numeric, SmallInteger, String, Table, Text, Time,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


def _uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


class Audited:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))


class Versioned:
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)


# ---------------- Organisation ----------------
class Region(Base, Audited, Versioned):
    __tablename__ = "region"
    id: Mapped[uuid.UUID] = _uuid_pk()
    code: Mapped[str] = mapped_column(String(10))
    name: Mapped[str] = mapped_column(String(100))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


team_region = Table(
    "team_region", Base.metadata,
    Column("team_id", UUID(as_uuid=True), ForeignKey("team.id", ondelete="CASCADE"), primary_key=True),
    Column("region_id", UUID(as_uuid=True), ForeignKey("region.id"), primary_key=True),
    Column("created_at", DateTime(timezone=True), server_default=func.now()),
    Column("created_by", UUID(as_uuid=True)),
)


class Team(Base, Audited, Versioned):
    __tablename__ = "team"
    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(100))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # A team works in one or more regions (sorted by name for display).
    regions: Mapped[list[Region]] = relationship(secondary=team_region, lazy="selectin",
                                                 order_by=lambda: func.lower(Region.name))

    @property
    def region_ids(self) -> list[uuid.UUID]:
        return [r.id for r in self.regions]

    @property
    def region_names(self) -> str:
        return ", ".join(r.name for r in self.regions)


class User(Base, Audited, Versioned):
    __tablename__ = "app_user"
    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(150))
    email: Mapped[str] = mapped_column(String(254))
    role: Mapped[str] = mapped_column(String(20))
    team_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("team.id"))
    status: Mapped[str] = mapped_column(String(10), default="Active")
    start_date: Mapped[date | None] = mapped_column(Date)
    employee_code: Mapped[str | None] = mapped_column(String(30))
    default_weekly_apv_goal: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)  # None = derived from the monthly goal
    chubb_writing_number: Mapped[str | None] = mapped_column(String(30))
    nlg_writing_number: Mapped[str | None] = mapped_column(String(30))
    fl_215_license_number: Mapped[str | None] = mapped_column(String(30))
    npn: Mapped[str | None] = mapped_column(String(10))
    cell_phone: Mapped[str | None] = mapped_column(String(20))
    address_line1: Mapped[str | None] = mapped_column(String(150))
    address_line2: Mapped[str | None] = mapped_column(String(150))
    city: Mapped[str | None] = mapped_column(String(80))
    state: Mapped[str | None] = mapped_column(String(2))
    zip: Mapped[str | None] = mapped_column(String(10))
    ltc_certificate_number: Mapped[str | None] = mapped_column(String(30))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    team: Mapped[Team | None] = relationship(lazy="joined")

    @property
    def region_ids(self) -> list[uuid.UUID]:  # REQ-ROLE-02: regions always derived from the team
        return self.team.region_ids if self.team else []

    @property
    def region_names(self) -> str | None:
        return self.team.region_names if self.team else None

    @property
    def is_field(self) -> bool:
        return self.role in ("agent", "team_leader")


class Credential(Base, Audited, Versioned):
    __tablename__ = "credential"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"), primary_key=True)
    password_hash: Mapped[str | None] = mapped_column(Text)
    password_status: Mapped[str] = mapped_column(String(10), default="default")
    set_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class AuthSetting(Base, Audited, Versioned):
    __tablename__ = "auth_setting"
    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True, default=1)
    default_password_hash: Mapped[str] = mapped_column(Text)
    default_set_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class UserSession(Base, Audited):
    __tablename__ = "user_session"
    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    token_hash: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ip: Mapped[str | None] = mapped_column(String(64))
    user_agent: Mapped[str | None] = mapped_column(String(300))


class LoginAttempt(Base, Audited):
    __tablename__ = "login_attempt"
    id: Mapped[uuid.UUID] = _uuid_pk()
    email: Mapped[str] = mapped_column(String(254))
    ip: Mapped[str | None] = mapped_column(String(64))
    success: Mapped[bool] = mapped_column(Boolean)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ConfigSetting(Base, Audited, Versioned):
    __tablename__ = "config_setting"
    id: Mapped[uuid.UUID] = _uuid_pk()
    key: Mapped[str] = mapped_column(String(50))
    value: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(String(200), default="")
    is_system: Mapped[bool] = mapped_column(Boolean, default=False)
    value_type: Mapped[str] = mapped_column(String(10), default="string")
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class UserPreference(Base, Audited):
    __tablename__ = "user_preference"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"), primary_key=True)
    key: Mapped[str] = mapped_column(String(50), primary_key=True)
    value: Mapped[str] = mapped_column(String(200))
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), default=uuid.uuid4)


# ---------------- PDA formats ----------------
class DeductionFrequency(Base, Audited):
    __tablename__ = "deduction_frequency"
    code: Mapped[str] = mapped_column(String(20), primary_key=True)
    label: Mapped[str] = mapped_column(String(40))
    periods_per_year: Mapped[int] = mapped_column(SmallInteger)
    sort_order: Mapped[int] = mapped_column(SmallInteger, default=0)
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), default=uuid.uuid4)


class PdaFormat(Base, Audited, Versioned):
    __tablename__ = "pda_format"
    id: Mapped[uuid.UUID] = _uuid_pk()
    code: Mapped[str] = mapped_column(String(30))
    layout_key: Mapped[str] = mapped_column(String(20))
    title: Mapped[str] = mapped_column(String(150))
    default_frequency: Mapped[str] = mapped_column(ForeignKey("deduction_frequency.code"))
    allows_20_pay: Mapped[bool] = mapped_column(Boolean, default=True)
    is_pending: Mapped[bool] = mapped_column(Boolean, default=False)
    employer_label: Mapped[str] = mapped_column(String(40), default="Employer")
    site_label: Mapped[str] = mapped_column(String(40), default="Location")
    carrier_label: Mapped[str | None] = mapped_column(String(60))
    sort_order: Mapped[int] = mapped_column(SmallInteger, default=0)
    products: Mapped[list["PdaProduct"]] = relationship(
        order_by="PdaProduct.sort_order", lazy="selectin", back_populates="pda_format")

    @property
    def is_generic(self) -> bool:
        return self.layout_key == "Generic"


class PdaProduct(Base, Audited, Versioned):
    __tablename__ = "pda_product"
    id: Mapped[uuid.UUID] = _uuid_pk()
    pda_format_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("pda_format.id"))
    name: Mapped[str] = mapped_column(String(100))
    sort_order: Mapped[int] = mapped_column(SmallInteger, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    pda_format: Mapped[PdaFormat] = relationship(back_populates="products")


# ---------------- Carriers & products ----------------
class Carrier(Base, Audited, Versioned):
    __tablename__ = "carrier"
    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(100))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CarrierProduct(Base, Audited, Versioned):
    __tablename__ = "carrier_product"
    id: Mapped[uuid.UUID] = _uuid_pk()
    carrier_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("carrier.id"))
    name: Mapped[str] = mapped_column(String(100))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# ---------------- Accounts & locations ----------------
class Account(Base, Audited, Versioned):
    __tablename__ = "account"
    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(200))
    type: Mapped[str] = mapped_column(String(20))
    region_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("region.id"))
    pda_format_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("pda_format.id"))
    status: Mapped[str] = mapped_column(String(10), default="Active")
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    region: Mapped[Region] = relationship(lazy="joined")
    pda_format: Mapped[PdaFormat] = relationship(lazy="joined")


class Location(Base, Audited, Versioned):
    __tablename__ = "location"
    id: Mapped[uuid.UUID] = _uuid_pk()
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("account.id"))
    name: Mapped[str] = mapped_column(String(200))
    region_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("region.id"))
    status: Mapped[str] = mapped_column(String(10), default="Active")
    address: Mapped[str | None] = mapped_column(String(300))
    contact_name: Mapped[str | None] = mapped_column(String(150))
    contact_phone: Mapped[str | None] = mapped_column(String(40))
    contact_email: Mapped[str | None] = mapped_column(String(254))
    location_status: Mapped[str] = mapped_column(String(20), default="Not Started")
    location_notes: Mapped[str | None] = mapped_column(Text)
    external_ref: Mapped[str | None] = mapped_column(String(30))
    district_zone: Mapped[str | None] = mapped_column(String(10))
    total_staff: Mapped[int | None] = mapped_column(Integer)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    account: Mapped[Account] = relationship(lazy="joined")
    region: Mapped[Region] = relationship(lazy="joined")


class LocationAssignment(Base, Audited, Versioned):
    __tablename__ = "location_assignment"
    id: Mapped[uuid.UUID] = _uuid_pk()
    location_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("location.id"))
    primary_agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    secondary_agent_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("app_user.id"))
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date] = mapped_column(Date)
    target_ap: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    target_enrollments: Mapped[int | None] = mapped_column(Integer)
    notes: Mapped[str | None] = mapped_column(Text)
    is_current: Mapped[bool] = mapped_column(Boolean, default=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_reason: Mapped[str | None] = mapped_column(String(40))


class Prospect(Base, Audited, Versioned):
    __tablename__ = "prospect"
    id: Mapped[uuid.UUID] = _uuid_pk()
    agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    business: Mapped[str] = mapped_column(String(200))
    employees: Mapped[int | None] = mapped_column(Integer)
    contact_name: Mapped[str] = mapped_column(String(150))
    contact_title: Mapped[str | None] = mapped_column(String(100))
    phone: Mapped[str | None] = mapped_column(String(40))
    email: Mapped[str | None] = mapped_column(String(254))
    location: Mapped[str | None] = mapped_column(String(300))
    payment_method: Mapped[str] = mapped_column(String(20), default="Payroll")
    status: Mapped[str] = mapped_column(String(30), default="Contacted")
    notes: Mapped[str | None] = mapped_column(Text)
    review_status: Mapped[str] = mapped_column(String(10), default="Pending")
    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("app_user.id"))
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    review_note: Mapped[str | None] = mapped_column(Text)
    location_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("location.id"))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# ---------------- Activity ----------------
class ActivityEntry(Base, Audited, Versioned):
    __tablename__ = "activity_entry"
    id: Mapped[uuid.UUID] = _uuid_pk()
    entry_date: Mapped[date] = mapped_column(Date)
    agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("account.id"))
    location_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("location.id"))
    pda_format_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("pda_format.id"))
    account_kind: Mapped[str] = mapped_column(String(10))
    meeting_mode: Mapped[str] = mapped_column(String(10))
    employee_name: Mapped[str] = mapped_column(String(150))
    employee_dob: Mapped[date | None] = mapped_column(Date)
    employee_email: Mapped[str | None] = mapped_column(String(254))
    employee_cell: Mapped[str | None] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(10))
    carrier: Mapped[str | None] = mapped_column(String(30))
    deduction_frequency: Mapped[str | None] = mapped_column(ForeignKey("deduction_frequency.code"))
    deduction_amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    total_ap: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0)
    referral_count: Mapped[int] = mapped_column(SmallInteger, default=0)
    notes: Mapped[str | None] = mapped_column(Text)
    source: Mapped[str] = mapped_column(String(20), default="app")
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("app_user.id"))
    cancel_reason: Mapped[str | None] = mapped_column(String(500))
    location: Mapped[Location] = relationship(lazy="joined")
    pda_format: Mapped[PdaFormat] = relationship(lazy="joined")
    details: Mapped["PdaDetails | None"] = relationship(lazy="selectin", cascade="all, delete-orphan", uselist=False)
    product_lines: Mapped[list["PdaProductLine"]] = relationship(lazy="selectin", cascade="all, delete-orphan")
    carrier_lines: Mapped[list["ActivityProductLine"]] = relationship(
        lazy="selectin", cascade="all, delete-orphan", order_by="ActivityProductLine.sort_order")
    referrals: Mapped[list["Referral"]] = relationship(lazy="selectin", cascade="all, delete-orphan")


class PdaDetails(Base, Audited):
    __tablename__ = "pda_details"
    entry_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("activity_entry.id"), primary_key=True)
    employee_ext_id: Mapped[str | None] = mapped_column(String(40))
    ssn_last4_enc: Mapped[bytes | None] = mapped_column(LargeBinary)
    employer_group_number: Mapped[str | None] = mapped_column(String(40))
    pda_region: Mapped[str | None] = mapped_column(String(10))
    deduction_start_date: Mapped[date | None] = mapped_column(Date)
    union_name: Mapped[str | None] = mapped_column(String(60))
    pda_date: Mapped[date | None] = mapped_column(Date)
    pda_status: Mapped[str | None] = mapped_column(String(12))
    signature_date: Mapped[date | None] = mapped_column(Date)
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), default=uuid.uuid4)


class PdaProductLine(Base, Audited):
    __tablename__ = "pda_product_line"
    id: Mapped[uuid.UUID] = _uuid_pk()
    entry_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("activity_entry.id"))
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("pda_product.id"))
    current_deduction: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0)
    change_deduction: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0)
    product: Mapped[PdaProduct] = relationship(lazy="joined")


class ActivityProductLine(Base, Audited):
    """One carrier product on a Log Activity entry's Payroll Deduction table."""
    __tablename__ = "activity_product_line"
    id: Mapped[uuid.UUID] = _uuid_pk()
    entry_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("activity_entry.id"))
    carrier_product_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("carrier_product.id"))
    carrier_name: Mapped[str] = mapped_column(String(100))
    product_name: Mapped[str] = mapped_column(String(100))
    current_deduction: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0)
    change_deduction: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0)
    sort_order: Mapped[int] = mapped_column(SmallInteger, default=0)


class Referral(Base, Audited, Versioned):
    __tablename__ = "referral"
    id: Mapped[uuid.UUID] = _uuid_pk()
    entry_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("activity_entry.id"))
    agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    type: Mapped[str] = mapped_column(String(12))
    name: Mapped[str] = mapped_column(String(200))
    contact: Mapped[str | None] = mapped_column(String(254))
    status: Mapped[str] = mapped_column(String(12), default="New")
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class FollowUp(Base, Audited, Versioned):
    __tablename__ = "follow_up"
    id: Mapped[uuid.UUID] = _uuid_pk()
    entry_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("activity_entry.id"))
    agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    employee_name: Mapped[str] = mapped_column(String(150))
    location_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("location.id"))
    status: Mapped[str] = mapped_column(String(10), default="Open")
    notes: Mapped[str | None] = mapped_column(Text)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    location: Mapped[Location] = relationship(lazy="joined")


# ---------------- Planning ----------------
class CalendarEvent(Base, Audited, Versioned):
    __tablename__ = "calendar_event"
    id: Mapped[uuid.UUID] = _uuid_pk()
    type: Mapped[str] = mapped_column(String(12))
    title: Mapped[str] = mapped_column(String(200))
    event_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date | None] = mapped_column(Date)
    all_day: Mapped[bool] = mapped_column(Boolean, default=False)
    start_time: Mapped[time | None] = mapped_column(Time)
    end_time: Mapped[time | None] = mapped_column(Time)
    team_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("team.id"))
    location_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("location.id"))
    notes: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str | None] = mapped_column(String(10))
    assigned_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("app_user.id"))
    assigned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    interviews: Mapped[int | None] = mapped_column(Integer)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attendees: Mapped[list["EventAttendee"]] = relationship(
        lazy="selectin", cascade="all, delete-orphan", order_by="EventAttendee.role")

    @property
    def user_ids(self) -> list[uuid.UUID]:
        return [a.user_id for a in sorted(self.attendees, key=lambda a: 0 if a.role == "primary" else 1)]


class EventAttendee(Base, Audited):
    __tablename__ = "event_attendee"
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("calendar_event.id"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"), primary_key=True)
    role: Mapped[str] = mapped_column(String(10), default="primary")
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), default=uuid.uuid4)


class AssignmentAck(Base, Audited):
    __tablename__ = "assignment_ack"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"), primary_key=True)
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("calendar_event.id"), primary_key=True)
    acknowledged_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), default=uuid.uuid4)


class WeeklyGoal(Base, Audited, Versioned):
    __tablename__ = "weekly_goal"
    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    week_start: Mapped[date] = mapped_column(Date)
    apv_goal: Mapped[Decimal] = mapped_column(Numeric(12, 2))


class MonthlyGoal(Base, Audited, Versioned):
    __tablename__ = "monthly_goal"
    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    month: Mapped[date] = mapped_column(Date)
    ap_goal: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0)
    employees_closed_goal: Mapped[int] = mapped_column(Integer, default=0)


class Holiday(Base, Audited):
    __tablename__ = "holiday"
    id: Mapped[uuid.UUID] = _uuid_pk()
    date: Mapped[date] = mapped_column(Date)
    name: Mapped[str] = mapped_column(String(120))
    source: Mapped[str] = mapped_column(String(10))


# ---------------- Imports, notifications, audit ----------------
class ImportJob(Base, Audited, Versioned):
    __tablename__ = "import_job"
    id: Mapped[uuid.UUID] = _uuid_pk()
    kind: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(12), default="pending")
    filename: Mapped[str | None] = mapped_column(String(255))
    file_sha256: Mapped[str] = mapped_column(String(64))
    total_rows: Mapped[int] = mapped_column(Integer, default=0)
    ready_rows: Mapped[int] = mapped_column(Integer, default=0)
    imported_rows: Mapped[int] = mapped_column(Integer, default=0)
    skipped_rows: Mapped[int] = mapped_column(Integer, default=0)
    rows: Mapped[list] = mapped_column(JSONB, default=list)
    error: Mapped[str | None] = mapped_column(Text)
    committed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class IdempotencyRecord(Base, Audited):
    __tablename__ = "idempotency_record"
    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"), primary_key=True)
    endpoint: Mapped[str] = mapped_column(String(200), primary_key=True)
    status_code: Mapped[int] = mapped_column(SmallInteger)
    response_body: Mapped[dict] = mapped_column(JSONB)
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), default=uuid.uuid4)


class NotificationLog(Base, Audited):
    __tablename__ = "notification_log"
    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    trigger: Mapped[str] = mapped_column(String(30))
    target_id: Mapped[str] = mapped_column(String(100))
    channel: Mapped[str] = mapped_column(String(10))
    title: Mapped[str] = mapped_column(String(200))
    body: Mapped[str | None] = mapped_column(String(500))
    url: Mapped[str | None] = mapped_column(String(300))
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class NotificationPreference(Base, Audited, Versioned):
    __tablename__ = "notification_preference"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"), primary_key=True)
    push_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    email_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), default=uuid.uuid4)


class PushSubscription(Base, Audited):
    __tablename__ = "push_subscription"
    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_user.id"))
    endpoint: Mapped[str] = mapped_column(Text)
    p256dh: Mapped[str] = mapped_column(Text)
    auth: Mapped[str] = mapped_column(Text)


class AuditLog(Base, Audited):
    __tablename__ = "audit_log"
    id: Mapped[uuid.UUID] = _uuid_pk()
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("app_user.id"))
    action: Mapped[str] = mapped_column(String(40))
    entity: Mapped[str] = mapped_column(String(40))
    entity_id: Mapped[str | None] = mapped_column(String(100))
    before: Mapped[dict | None] = mapped_column(JSONB)
    after: Mapped[dict | None] = mapped_column(JSONB)
    request_id: Mapped[str | None] = mapped_column(String(64))
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
